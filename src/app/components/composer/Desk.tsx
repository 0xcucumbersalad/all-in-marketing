import { useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CalendarOff, Copy, Ellipsis, ImagePlus, Trash2 } from 'lucide-react'
import { type ClipboardEvent, type DragEvent, type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { Channel } from '@shared/contract'
import { PLATFORM_IDS, PLATFORMS } from '@shared/platforms'
import { MediaPicker } from '@/components/MediaPicker'
import { PageHeader } from '@/components/page'
import { Button, IconButton, Segmented } from '@/components/ui/button'
import { Tag } from '@/components/ui/feedback'
import { Menu, useConfirm } from '@/components/ui/overlay'
import { api, keys, messageOf } from '@/lib/api'
import { AccountList, type AccountActions, ownTextId, rowId } from './AccountList'
import { type Blocker, blockers, changeTarget, checkTargets, formatUsd, hasContent, inOrder, MAX_MEDIA, pick, totalCost, unpick } from './draft'
import { lastAccounts, postLanguage } from './local'
import { MediaList } from './MediaList'
import { BlockedDialog, GoneNotice, RestoredNotice, SaveStatus, StaleNotice } from './Notices'
import { previewId, Previews } from './Previews'
import { ScheduleDialog } from './ScheduleDialog'
import { forgetLists } from './refresh'
import { conflictOf, type Session, type SessionState } from './session'
import { TextBox } from './TextBox'
import { startingTime, whenInSentence } from './times'
import { useLeaveGuard } from './useLeaveGuard'
import { canUpload, useUploads } from './useUploads'

type OpenDialog = 'schedule' | 'blocked' | null

/** Writing on one side, previews on the other. */
export function Desk({
  session,
  state,
  channels,
  suggestedAt,
  banner,
}: {
  session: Session
  state: SessionState
  channels: Channel[]
  suggestedAt: number | null
  banner?: ReactNode
}) {
  const { draft, server } = state
  const navigate = useNavigate()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [pane, setPane] = useState<'write' | 'preview'>('write')
  const writingAt = useRef(0)
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const [picking, setPicking] = useState(false)
  const [dropping, setDropping] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const uploads = useUploads((media) => {
    session.edit((current) => ({ ...current, media: [...current.media, media] }))
    void queryClient.invalidateQueries({ queryKey: keys.media() })
  })

  const scheduled = server?.status === 'scheduled'
  const scheduledAt = server?.scheduledAt ?? null
  const active = uploads.items.filter((item) => !item.error).length
  const checks = useMemo(() => checkTargets(draft, channels), [draft, channels])
  const blocked = blockers(draft, checks, { active, failed: uploads.items.length - active })
  const conflict = conflictOf(state.error)
  const picked = inOrder(channels).filter((channel) => draft.targets.some((target) => target.channelId === channel.id))
  const previewed = useDeferredValue(draft)

  const nameOf = (channelId: string) => {
    const channel = channels.find((item) => item.id === channelId)
    return channel ? `${PLATFORMS[channel.platform].name} (${channel.handle})` : 'Disconnected account'
  }

  useLeaveGuard({
    dirty: session.isDirty,
    reason: () => {
      if (active > 0) return 'Files are still uploading. Leaving stops them.'
      if (!session.isDirty()) return null
      if (scheduled) return 'Your changes to this scheduled post are not saved. They stay in this browser and will be here when you open the post again.'
      return state.phase === 'failed' ? 'This post could not be saved. Its text stays in this browser and will be here when you come back.' : null
    },
  })

  /** On narrow screens: previews start at the top, and writing goes on where it was. */
  const switchPane = (next: typeof pane) => {
    if (next === 'preview') writingAt.current = window.scrollY
    setPane(next)
    requestAnimationFrame(() => window.scrollTo({ top: next === 'preview' ? 0 : writingAt.current }))
  }

  // ---------------------------------------------------------------- changes

  const pickAccounts = (next: Parameters<typeof session.edit>[0]) => {
    session.edit(next)
    lastAccounts.write(session.getState().draft.targets.map((target) => target.channelId))
  }
  const accountActions: AccountActions = {
    pick: (list) => pickAccounts((current) => pick(current, list, postLanguage.read())),
    unpick: (ids) => pickAccounts((current) => unpick(current, ids)),
    customise(channelId) {
      session.edit((current) => changeTarget(current, channelId, { bodyOverride: current.body }))
      focusSoon(ownTextId(channelId))
    },
    useShared(channelId) {
      const own = draft.targets.find((target) => target.channelId === channelId)?.bodyOverride ?? null
      session.edit((current) => changeTarget(current, channelId, { bodyOverride: null }))
      focusSoon(rowId(channelId))
      if (own !== null && own.trim() && own !== draft.body) {
        toast(`${nameOf(channelId)} uses the shared text again.`, {
          action: { label: 'Undo', onClick: () => session.edit((current) => changeTarget(current, channelId, { bodyOverride: own })) },
        })
      }
    },
    writeOwn: (channelId, text) => session.edit((current) => changeTarget(current, channelId, { bodyOverride: text })),
    setOptions(channelId, options) {
      if (options.blueskyLanguage) postLanguage.write(options.blueskyLanguage)
      session.edit((current) => changeTarget(current, channelId, { options }))
    },
    onFocus: (channelId) => document.getElementById(previewId(channelId))?.scrollIntoView({ block: 'nearest' }),
  }

  const addFiles = (files: File[]) => {
    const usable = files.filter(canUpload)
    const refused = files.find((file) => !canUpload(file))
    if (refused) toast.error(`${refused.name} cannot be added. Use a JPEG, PNG or WebP image, or an MP4 or MOV video.`)
    const room = MAX_MEDIA - draft.media.length - uploads.items.length
    if (usable.length > room) toast.error(`A post holds up to ${MAX_MEDIA} files, so ${usable.length - Math.max(0, room)} were left out.`)
    if (room > 0 && usable.length > 0) uploads.add(usable.slice(0, room))
  }
  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files]
    // Word processors put a picture of the text next to the text itself.
    if (files.length === 0 || event.clipboardData.getData('text/plain')) return
    event.preventDefault()
    addFiles(files)
  }
  const dragsFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')

  // -------------------------------------------------------------- finishing

  const tell = (error: unknown) => {
    // Conflicts have their own notice above the post.
    if (!conflictOf(error)) toast.error(messageOf(error))
  }
  const save = async () => {
    if (!hasContent(draft) && !server) return void toast('Nothing to save yet. Write something or add media.')
    if (conflict) return
    if (scheduled && !session.isDirty()) return void toast('No changes to save.')
    if (scheduled && blocked.length > 0) return setDialog('blocked')
    try {
      await session.save()
      toast.success(scheduled && scheduledAt ? `Changes saved. Still goes out ${whenInSentence(scheduledAt)}.` : 'Draft saved')
    } catch (error) {
      // A draft that cannot be saved already says so next to the title.
      if (scheduled) tell(error)
    }
  }
  const openSchedule = () => {
    if (!conflict) setDialog(blocked.length > 0 ? 'blocked' : 'schedule')
  }
  const schedule = async (at: number) => {
    try {
      await session.run((id) => api.schedulePost(id, at))
    } catch (error) {
      if (!conflictOf(error)) throw error
      return setDialog(null)
    }
    void queryClient.invalidateQueries({ queryKey: keys.activity() })
    if (scheduled) {
      setDialog(null)
      return void toast.success(`Time changed. Goes out ${whenInSentence(at)}.`)
    }
    toast.success(`Post scheduled for ${whenInSentence(at)}`, { action: { label: 'Write another', onClick: () => navigate('/compose') } })
    navigate('/')
  }
  const publish = async () => {
    if (conflict) return
    if (blocked.length > 0) return setDialog('blocked')
    const count = draft.targets.length
    const accounts = count === 1 ? '1 account' : `${count} accounts`
    const agreed = await confirm({ title: `Publish to ${accounts} now?`, body: <PublishSummary names={picked.map((channel) => nameOf(channel.id))} cost={cost} />, action: 'Publish now' })
    if (!agreed) return
    setPublishing(true)
    try {
      await session.run(api.publishPost)
      void queryClient.invalidateQueries({ queryKey: keys.activity() })
      toast.success(`Publishing to ${accounts}`)
      navigate('/activity')
    } catch (error) {
      tell(error)
      setPublishing(false)
    }
  }
  const duplicate = async () => {
    if (!server) return
    try {
      if (!scheduled) await session.save()
      const copy = await api.duplicatePost(server.id)
      toast('Post duplicated. This copy is a draft.')
      navigate(`/compose/${copy.id}`)
    } catch (error) {
      tell(error)
    }
  }
  const unschedule = async () => {
    try {
      await session.run(api.unschedulePost)
      toast('Taken off the schedule. This post is a draft now.')
    } catch (error) {
      tell(error)
    }
  }
  const remove = async () => {
    const agreed = await confirm({
      title: scheduled ? 'Delete this scheduled post?' : 'Delete this draft?',
      body: `${scheduled ? 'It will not go out. ' : ''}This cannot be undone. Its media stays in the library.`,
      action: scheduled ? 'Delete post' : 'Delete draft',
      danger: true,
    })
    if (!agreed) return
    try {
      await session.remove()
      forgetLists(queryClient)
      toast(scheduled ? 'Post deleted' : 'Draft deleted')
      navigate('/')
    } catch (error) {
      tell(error)
    }
  }
  const reload = async () => {
    if (!server) return
    try {
      session.replaceWith(await api.post(server.id))
    } catch (error) {
      toast.error(messageOf(error))
      if (conflict === 'gone') {
        await session.remove().catch(() => {})
        navigate('/')
      }
    }
  }

  const goTo = (part: Blocker['part']) => {
    setDialog(null)
    setPane('write')
    if (part === 'text') return focusSoon('text-shared')
    if (part === 'media') return focusSoon('composer-media')
    if (part === 'accounts') return focusSoon('composer-accounts')
    const own = draft.targets.find((target) => target.channelId === part.channelId)?.bodyOverride
    focusSoon(own === null || own === undefined ? rowId(part.channelId) : ownTextId(part.channelId))
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      const saves = event.key.toLowerCase() === 's'
      if (!saves && event.key !== 'Enter') return
      event.preventDefault()
      if (event.repeat || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (saves) void save()
      else openSchedule()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  // ------------------------------------------------------------------- view

  const sharesText = (channel: Channel) => draft.targets.some((target) => target.channelId === channel.id && target.bodyOverride === null)
  const sharedPlatforms = PLATFORM_IDS.filter((platform) => channels.some((channel) => channel.platform === platform && sharesText(channel)))
  const cost = totalCost(draft, channels)

  return (
    <>
      <PageHeader title={scheduled ? 'Edit scheduled post' : 'Write a post'}>
        {scheduled && scheduledAt ? (
          <span className="flex items-center gap-2 max-sm:order-last max-sm:basis-full">
            <Tag tone="booked">Scheduled</Tag>
            <span className="min-w-0 flex-1 font-semibold">Goes out {whenInSentence(scheduledAt)}</span>
            <Button size="sm" onClick={() => setDialog('schedule')}>
              Change time
            </Button>
          </span>
        ) : null}
        {/* As tall as the menu that appears on the first save, so nothing jumps while typing. */}
        <span className="flex min-h-9 min-w-0 items-center gap-2 pointer-coarse:min-h-11">
          <SaveStatus state={state} dirty={session.isDirty()} onRetry={() => void session.save().catch(() => {})} />
          {server ? (
            <Menu
              trigger={<IconButton icon={Ellipsis} label="More for this post" />}
              items={[
                { label: 'Duplicate', icon: Copy, onSelect: () => void duplicate() },
                ...(scheduled ? [{ label: 'Take off the schedule', icon: CalendarOff, onSelect: () => void unschedule() }] : []),
                { label: scheduled ? 'Delete post' : 'Delete draft', icon: Trash2, danger: true, onSelect: () => void remove() },
              ]}
            />
          ) : null}
        </span>
      </PageHeader>

      <div className="sticky top-13 z-20 flex border-b border-line bg-ground px-4 py-2 sm:px-6 lg:hidden [&>div]:w-full [&_button]:h-9 [&_button]:flex-1">
        <Segmented
          label="Show"
          value={pane}
          onChange={switchPane}
          options={[
            { value: 'write', label: 'Write' },
            { value: 'preview', label: `Previews${draft.targets.length > 0 ? ` (${draft.targets.length})` : ''}` },
          ]}
        />
      </div>

      <div
        className="flex flex-1 flex-col bg-surface sm:mx-6 sm:mb-6 lg:grid lg:grid-cols-[minmax(0,1fr)_26rem] xl:grid-cols-[minmax(0,1fr)_42rem]"
        onPaste={onPaste}
        onDragOver={(event) => {
          if (!dragsFiles(event)) return
          event.preventDefault()
          setDropping(true)
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropping(false)
        }}
        onDrop={(event) => {
          if (!dragsFiles(event)) return
          event.preventDefault()
          setDropping(false)
          addFiles([...event.dataTransfer.files])
        }}
      >
        {/* On narrow screens this box steps aside, so the bar at the end stays in view under the previews too. */}
        <div className="contents min-w-0 lg:flex lg:flex-col">
          <div className={clsx('flex flex-1 flex-col', pane === 'preview' && 'max-lg:hidden')}>
            {conflict === 'stale' ? <StaleNotice onReload={() => void reload()} onOverwrite={() => void session.overwrite().catch(tell)} /> : null}
            {conflict === 'gone' ? <GoneNotice message={messageOf(state.error)} onOpen={() => void reload()} onKeep={() => void session.saveAsNew().catch(tell)} /> : null}
            {conflict ? null : banner}
            {state.restoredAt && !conflict ? <RestoredNotice at={state.restoredAt} onBack={() => void reload()} onKeep={session.keepRestored} /> : null}

            <div className="flex flex-1 flex-col gap-5 px-4 py-4 sm:px-5">
              <div className={clsx('flex flex-col gap-2', dropping && 'outline-2 outline-offset-6 outline-dashed outline-ink')}>
                <TextBox
                  id="text-shared"
                  label="Shared text"
                  value={draft.body}
                  onChange={(body) => session.edit((current) => ({ ...current, body }))}
                  platforms={sharedPlatforms}
                  autoFocus={!server && !hasContent(draft)}
                  placeholder="What do you want to say?"
                  header={
                    <p className="flex flex-wrap gap-x-2">
                      <span className="font-semibold">Shared text</span>
                      <span className="text-muted">
                        {draft.targets.length === 0
                          ? 'Goes to every account you pick'
                          : sharedPlatforms.length === 0
                            ? 'Not used: every picked account has its own text below'
                            : `Goes to ${new Intl.ListFormat('en').format(sharedPlatforms.map((id) => PLATFORMS[id].name))}`}
                      </span>
                    </p>
                  }
                  footer={
                    <Button size="sm" variant="ghost" icon={ImagePlus} className="-ml-2" onClick={() => setPicking(true)}>
                      Add media
                    </Button>
                  }
                />
                <p className="text-sm text-muted">{dropping ? 'Drop to add to this post' : draft.media.length === 0 ? 'You can also paste or drop files here.' : 'Every account gets the same media, in this order. Alt text is saved with the file.'}</p>
                <div id="composer-media" tabIndex={-1} className="outline-none empty:hidden">
                  {draft.media.length > 0 || uploads.items.length > 0 ? (
                    <MediaList media={draft.media} uploads={uploads} onChange={(change) => session.edit((current) => ({ ...current, media: change(current.media) }))} />
                  ) : null}
                </div>
              </div>
              <div id="composer-accounts" tabIndex={-1} className="outline-none">
                <AccountList channels={channels} draft={draft} checks={checks} actions={accountActions} />
              </div>
            </div>
          </div>

          <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 flex max-lg:order-last flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-2.5 sm:px-5 md:bottom-0">
            <div className="min-w-0 flex-1 text-sm max-sm:basis-full">
              {!hasContent(draft) && !server ? null : blocked.length > 0 ? (
                <button type="button" onClick={() => setDialog('blocked')} className="max-w-full truncate font-semibold text-brick underline underline-offset-2">
                  {blocked.length === 1 ? '1 thing to fix' : `${blocked.length} things to fix`}
                </button>
              ) : (
                <p className="truncate text-muted">
                  Ready for {draft.targets.length === 1 ? '1 account' : `${draft.targets.length} accounts`}
                  {cost > 0 ? `. X charges ${formatUsd(cost)}` : ''}
                </p>
              )}
            </div>
            {scheduled ? null : (
              <Button variant="ghost" onClick={() => void save()} title="Save draft (Ctrl or Cmd and S)" className="max-sm:px-2.5">
                Save draft
              </Button>
            )}
            <Button onClick={() => void publish()} busy={publishing}>
              Publish now
            </Button>
            {scheduled ? (
              <Button variant="primary" onClick={() => void save()} busy={state.phase === 'saving'} title="Save changes (Ctrl or Cmd and S)">
                Save changes
              </Button>
            ) : (
              <Button variant="primary" onClick={openSchedule} title="Schedule post (Ctrl or Cmd and Enter)">
                Schedule post
              </Button>
            )}
          </div>
        </div>

        <section aria-label="Previews" className={clsx('min-w-0 bg-sunken max-lg:flex-1', pane === 'write' && 'max-lg:hidden')}>
          <div className="lg:sticky lg:top-13 lg:max-h-[calc(100dvh-3.25rem)] lg:overflow-y-auto">
            <Previews channels={channels} draft={previewed} />
          </div>
        </section>
      </div>

      <MediaPicker
        open={picking}
        onOpenChange={setPicking}
        selected={draft.media}
        max={MAX_MEDIA}
        onPick={(media) => {
          // Keep our copy of anything already here: its alt text may be newer.
          session.edit((current) => ({ ...current, media: media.map((item) => current.media.find((other) => other.id === item.id) ?? item) }))
          setPicking(false)
        }}
      />
      {dialog === 'schedule' ? (
        <ScheduleDialog
          title={scheduled ? 'Change the time' : 'Schedule post'}
          action={scheduled ? 'Change time' : 'Schedule post'}
          startAt={startingTime(new Date(), scheduledAt, suggestedAt)}
          onClose={() => setDialog(null)}
          onSubmit={schedule}
        >
          <div className="text-sm text-muted">
            Goes to {new Intl.ListFormat('en').format(picked.map((channel) => nameOf(channel.id)))}.{cost > 0 ? ` X charges ${formatUsd(cost)} when it is sent.` : ''}
            {scheduled && session.isDirty() ? ' Your unsaved changes are saved too.' : ''}
          </div>
        </ScheduleDialog>
      ) : null}
      {dialog === 'blocked' && blocked.length > 0 ? (
        <BlockedDialog title={scheduled ? 'Not ready to save' : 'Not ready to go out'} list={blocked} nameOf={nameOf} onGo={goTo} onClose={() => setDialog(null)} />
      ) : null}
    </>
  )
}

function PublishSummary({ names, cost }: { names: string[]; cost: number }) {
  return (
    <>
      <p>It goes out right away and cannot be taken back from here.</p>
      <ul className="mt-2 max-h-60 overflow-y-auto border-t border-line text-ink">
        {names.map((name) => (
          <li key={name} className="border-b border-line py-1.5">
            {name}
          </li>
        ))}
      </ul>
      {cost > 0 ? <p className="mt-2">X charges {formatUsd(cost)} for this post.</p> : null}
    </>
  )
}

/** After dialogs have closed and handed the focus back. */
function focusSoon(id: string) {
  setTimeout(() => {
    const element = document.getElementById(id)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: 'center' })
  }, 60)
}
