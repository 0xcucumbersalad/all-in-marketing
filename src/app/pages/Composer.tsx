import { PageHeader, Panel } from '@/components/page'
import { EmptyState } from '@/components/ui/feedback'

export default function Composer() {
  return (
    <>
      <PageHeader title="Write a post" />
      <Panel>
        <EmptyState title="Not built yet" />
      </Panel>
    </>
  )
}
