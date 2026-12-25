import { formatUsd } from './composer/draft'

/** What someone agrees to when a post goes out at once. */
export function PublishSummary({ text, names, cost }: { text?: string; names: string[]; cost: number }) {
  return (
    <>
      {text ? <p className="mb-2 text-ink">“{text}”</p> : null}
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
