import { PageHeader, Panel } from '@/components/page'
import { EmptyState } from '@/components/ui/feedback'

export default function Accounts() {
  return (
    <>
      <PageHeader title="Accounts" />
      <Panel>
        <EmptyState title="Not built yet" />
      </Panel>
    </>
  )
}
