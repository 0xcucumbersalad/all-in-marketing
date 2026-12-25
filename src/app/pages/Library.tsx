import { PageHeader, Panel } from '@/components/page'
import { EmptyState } from '@/components/ui/feedback'

export default function Library() {
  return (
    <>
      <PageHeader title="Library" />
      <Panel>
        <EmptyState title="Not built yet" />
      </Panel>
    </>
  )
}
