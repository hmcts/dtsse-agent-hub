import Link from "next/link";
import { Badge, LINK, PRIMARY, plural, when } from "@/components/feedback/dev/look";
import { FeedbackHeader } from "@/components/feedback/dev/ProjectList";
import type { VerificationSummary } from "@/visual-regression/store";
import { comparesText, scopeText } from "@/visual-regression/verification";
import { NEW_VERIFICATION_PATH, TOOL_SUBTITLE, TOOL_TITLE, VISUAL_REGRESSION_PATH, verificationPath } from "./look";

/** The tool's landing page: the way to start a verification, and the viewer's own and their team's. */
export function VerificationList({ verifications, archived }: Readonly<{ verifications: readonly VerificationSummary[]; archived: boolean }>) {
  return (
    <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-5 pb-10 pt-5">
      <div className="flex flex-col gap-1">
        <FeedbackHeader title={TOOL_TITLE}>
          <Link href={NEW_VERIFICATION_PATH} className={PRIMARY}>
            Start a new verification
          </Link>
        </FeedbackHeader>
        <p className="text-pretty text-[15px] text-asst-body">{TOOL_SUBTITLE}</p>
      </div>
      <p className="text-pretty text-[13px] text-asst-muted">
        A verification checks a new service against the one it replaces, page by page: what each page says, how it is laid out, and how accessible it is. Set
        one up once, and the team comes back to it for every run.
      </p>
      <div className="text-[13px]">
        <Link href={archived ? VISUAL_REGRESSION_PATH : `${VISUAL_REGRESSION_PATH}?archived=1`} className={LINK}>
          {archived ? "Hide archived verifications" : "Show archived verifications"}
        </Link>
      </div>
      {verifications.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-asst-line px-5 py-6">
          <p className="text-[15px]">{archived ? "You have no verifications." : "You have no verifications yet."}</p>
          <p className="text-[13px] text-asst-muted">Choose the services to compare and how much of them to check.</p>
          <Link href={NEW_VERIFICATION_PATH} className={PRIMARY}>
            Start a new verification
          </Link>
        </div>
      ) : (
        <table className="w-full border-collapse text-left text-[13px]">
          <caption className="sr-only">Your verifications</caption>
          <thead>
            <tr className="border-b border-asst-line text-xs text-asst-faint">
              <th scope="col" className="py-2 pr-3 font-medium">
                Verification
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Compares
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Checks
              </th>
              <th scope="col" className="py-2 font-medium">
                Last changed
              </th>
            </tr>
          </thead>
          <tbody>
            {verifications.map((verification) => (
              <tr key={verification.id} className="border-b border-asst-line">
                <td className="py-2.5 pr-3">
                  <Link href={verificationPath(verification.id)} className={LINK}>
                    {verification.name}
                  </Link>
                  <span className="ml-2 text-xs text-asst-faint">{verification.access === "owner" ? "yours" : `${verification.owner.name}'s`}</span>
                  {verification.archivedAt === null ? null : (
                    <span className="ml-2">
                      <Badge status="resolved">archived</Badge>
                    </span>
                  )}
                </td>
                <td className="py-2.5 pr-3">{comparesText(verification.referenceUrl, verification.targetUrl)}</td>
                <td className="py-2.5 pr-3">{scopeText(verification.scope, verification.scopeValue)}</td>
                <td className="py-2.5">
                  <time dateTime={verification.updatedAt}>{when(verification.updatedAt)}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="sr-only">{plural(verifications.length, "verification")} listed.</p>
    </div>
  );
}
