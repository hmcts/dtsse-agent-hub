import type { SidebarKind } from "@/assistant/views";
import { verificationPath } from "@/components/visual-regression/look";

/** Where a sidebar row, or a search result for one, opens: a chat, a feedback project, a Bulk Scan form's editor or a verification. */
export function rowHref(item: { kind: SidebarKind; id: string }): string {
  switch (item.kind) {
    case "feedback":
      return `/assistant/feedback/${item.id}`;
    case "form":
      return `/assistant/bulk-scan/${item.id}`;
    case "verification":
      return verificationPath(item.id);
    default:
      return `/assistant/${item.id}`;
  }
}
