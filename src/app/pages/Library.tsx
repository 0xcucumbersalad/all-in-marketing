import { useQuery } from '@tanstack/react-query'
import { useId, useMemo } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import type { Media, MediaKind } from '@shared/contract'
import { AddFilesButton, FileDropArea } from '@/components/library/add-files'
import { ContactSheet, ContactSheetSkeleton, sheetShape } from '@/components/library/ContactSheet'
import { countOf, formatDuration, usageText } from '@/components/library/describe'
import { MediaDetail } from '@/components/library/MediaDetail'
import { UploadList } from '@/components/library/UploadList'
import { MediaThumb } from '@/components/MediaThumb'
import { PageHeader, Panel } from '@/components/page'
import { Button, Segmented } from '@/components/ui/button'
import { EmptyState, ErrorNotice } from '@/components/ui/feedback'
import { Checkbox } from '@/components/ui/field'
import { api, keys } from '@/lib/api'
import { useUploads } from '@/lib/uploads'

/** The filters and the open file live in the address, so Back and reload land where you were. */
function useLibraryView() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const openedHere = useLocation().state === 'opened-from-sheet'
  const kind = params.get('kind')
  const go = (patch: Record<string, string | null>, options: { replace: boolean; state?: string }) => {
    const next = new URLSearchParams(params)
    for (const [name, value] of Object.entries(patch)) value ? next.set(name, value) : next.delete(name)
    void navigate({ search: next.toString() }, options)
  }
  return {
    kind: kind === 'image' || kind === 'video' ? kind : null,
    unusedOnly: params.has('unused'),
    openId: params.get('item'),
    setKind: (next: MediaKind | null) => go({ kind: next }, { replace: true }),
    setUnusedOnly: (next: boolean) => go({ unused: next ? '1' : null }, { replace: true }),
    showAll: () => go({ kind: null, unused: null }, { replace: true }),
    open: (id: string) => go({ item: id }, { replace: false, state: 'opened-from-sheet' }),
    step: (id: string) => go({ item: id }, { replace: true, state: openedHere ? 'opened-from-sheet' : undefined }),
    close: () => (openedHere ? void navigate(-1) : go({ item: null }, { replace: true })),
  }
}

export default function Library() {
  const library = useQuery({ queryKey: keys.media(), queryFn: api.media })
  const { uploads, add, cancel, retry, dismiss } = useUploads()
  const view = useLibraryView()
  const unusedId = useId()

  const all = library.data
  const isEmpty = all?.length === 0 && uploads.length === 0
  const shown = useMemo(
    () => (all ?? []).filter((item) => (!view.kind || item.kind === view.kind) && (!view.unusedOnly || item.usedIn === 0)),
    [all, view.kind, view.unusedOnly],
  )
  const openItem = all?.find((item) => item.id === view.openId)
  // A file opened by its address may be outside the current filter. Then step through everything.
  const browsing = openItem && !shown.includes(openItem) ? (all ?? []) : shown
  const openIndex = openItem ? browsing.indexOf(openItem) : -1

  return (
    <>
      <PageHeader title="Library">
        {all && all.length > 0 ? (
          <>
            <label htmlFor={unusedId} className="flex items-center gap-2 pointer-coarse:min-h-11">
              <Checkbox id={unusedId} checked={view.unusedOnly} onCheckedChange={(checked) => view.setUnusedOnly(checked === true)} />
              Unused only
            </label>
            <Segmented
              label="Kind of file"
              value={view.kind ?? 'all'}
              onChange={(value) => view.setKind(value === 'all' ? null : value)}
              options={[
                { value: 'all', label: 'All' },
                { value: 'image', label: 'Images' },
                { value: 'video', label: 'Videos' },
              ]}
            />
          </>
        ) : null}
        {isEmpty ? null : <AddFilesButton onFiles={(files) => add(files)} />}
      </PageHeader>
      <FileDropArea onFiles={(files) => add(files)} label="Drop to add to the library" />

      <Panel className="flex-1 px-4 py-4 sm:px-5">
        <UploadList uploads={uploads} cancel={cancel} retry={retry} dismiss={dismiss} />
        {library.error ? <ErrorNotice error={library.error} onRetry={() => library.refetch()} className="mb-4" /> : null}
        {library.isPending ? (
          <div role="status" aria-label="Loading your files">
            <ContactSheetSkeleton size="large" />
          </div>
        ) : null}
        {isEmpty ? (
          <div className="-mx-4 -my-4 sm:-mx-5">
            <EmptyState title="No images or videos yet" action={<AddFilesButton variant="primary" onFiles={(files) => add(files)} />}>
              Pick files from your device, or drop or paste them anywhere on this page. Images are saved in a format and size that every platform accepts.
            </EmptyState>
          </div>
        ) : null}
        {all && all.length > 0 ? (
          <>
            <p className="mb-3 flex flex-wrap gap-x-4 text-sm text-muted">
              <span role="status">{shown.length === all.length ? countOf(all.length, 'file') : `${shown.length} of ${countOf(all.length, 'file')}`}</span>
              <span className="pointer-coarse:hidden">Drop or paste files anywhere on this page to add them.</span>
            </p>
            {shown.length > 0 ? (
              <ContactSheet items={shown} size="large" aria-label="Files">
                {(item, tile) => (
                  <button type="button" {...tile} onClick={() => view.open(item.id)} className="group block w-full text-left">
                    <span className="relative block" style={{ aspectRatio: sheetShape(item) }}>
                      <MediaThumb media={item} fit="contain" />
                      <span aria-hidden className="absolute inset-0 border border-ink/15 group-hover:border-2 group-hover:border-ink" />
                    </span>
                    <span className="type-narrow mt-1.5 block truncate text-sm font-semibold">{item.filename}</span>
                    <span className="type-narrow block truncate text-xs text-muted">{caption(item)}</span>
                  </button>
                )}
              </ContactSheet>
            ) : (
              <div className="flex flex-col items-start gap-3 py-6">
                <p>{noMatches(all, view.kind)}</p>
                <Button onClick={view.showAll}>Show all files</Button>
              </div>
            )}
          </>
        ) : null}
      </Panel>

      {openItem ? (
        <MediaDetail
          media={openItem}
          place={openIndex + 1}
          total={browsing.length}
          onStep={(by) => view.step(browsing[openIndex + by]!.id)}
          onClose={view.close}
        />
      ) : null}
    </>
  )
}

function caption(item: Media): string {
  const parts = [usageText(item)]
  if (item.durationMs) parts.push(formatDuration(item.durationMs))
  if (item.kind === 'image' && !item.alt) parts.push('no alt text')
  return parts.join(', ')
}

function noMatches(all: Media[], kind: MediaKind | null): string {
  const what = kind === null ? 'files' : `${kind}s`
  const some = all.some((item) => kind === null || item.kind === kind)
  return some ? `All your ${what} are in a post.` : `There are no ${what} in the library yet.`
}
