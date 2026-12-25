import { PageHeader, Panel } from '@/components/page'
import { EmptyState } from '@/components/ui/feedback'

export default function Activity() {
  return (
    <>
      <PageHeader title="Activity" />
      <Panel>
        <EmptyState title="Not built yet" />
      </Panel>
    </>
  )
}
