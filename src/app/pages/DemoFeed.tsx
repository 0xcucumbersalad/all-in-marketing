import { PageHeader, Panel } from '@/components/page'
import { EmptyState } from '@/components/ui/feedback'

export default function DemoFeed() {
  return (
    <>
      <PageHeader title="Demo feed" />
      <Panel>
        <EmptyState title="Not built yet" />
      </Panel>
    </>
  )
}
