import { badge, Tone } from "@/lib/ui";
import { ProposalStatus } from "@/types/database";

const TONE: Record<ProposalStatus, Tone> = {
  approved: "mint",
  rejected: "rose",
  pending: "butter",
  cancelled: "stone",
};

/** A request's status as a coloured label. */
export default function StatusMark({ status }: { status: ProposalStatus }) {
  return <span className={`${badge(TONE[status])} capitalize`}>{status}</span>;
}
