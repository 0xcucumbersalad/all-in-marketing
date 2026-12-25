import { PageHeader, Panel } from '@/components/page'
import { EmptyState } from '@/components/ui/feedback'

export default function Calendar() {
  return (
    <>
      <PageHeader title="Calendar" />
      <Panel>
        <EmptyState title="Not built yet" />
      </Panel>
    </>
  )
}
