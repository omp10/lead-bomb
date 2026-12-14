import { Inbox } from 'lucide-react';
import { Empty } from '@/components/ui';

export default function InboxIndex() {
  return (
    <div className="grid h-full place-items-center">
      <Empty title="Select a conversation" icon={<Inbox className="size-8" />}>
        AI replies, drafts waiting for approval and threads a person has taken over all appear here.
      </Empty>
    </div>
  );
}
