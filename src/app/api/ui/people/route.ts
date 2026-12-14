import type { NextRequest } from "next/server";
import { canAskPeopleFor, offeredPeople, type PeoplePurpose, peopleFetchLimit, peopleLookup } from "@/access/rules";
import { json } from "@/agent-api/http";
import { prisma } from "@/store/prisma";
import { searchUsers } from "@/users/store";
import { uiViewer } from "../request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * People the share dialog can offer: `?q=`, matched against the names and addresses of everyone who has used the hub.
 *
 * `?for=actions` is the action log's person picker, which may offer the viewer themselves too (`offeredPeople`)
 * and anyone at all, but only to a reader: for anyone else it offers nobody, since their log is fixed to themselves.
 *
 * It is an access surface of its own — it says who uses the hub — so what it may answer is `peopleLookup`'s and
 * the rules' (`canAskPeopleFor`, `offeredPeople`) rather than this handler's. A query too short to be specific gets an empty list rather than
 * everyone, which is what keeps it from being a way to read the hub's user list.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const viewer = await uiViewer(request);
  if (viewer instanceof Response) {
    return viewer;
  }
  const lookup = peopleLookup(request.nextUrl.searchParams.get("q") ?? "");
  if (!lookup.ok) {
    return json({ people: [] });
  }
  const purpose: PeoplePurpose = request.nextUrl.searchParams.get("for") === "actions" ? "actions" : "share";
  if (!canAskPeopleFor(viewer, purpose)) {
    return json({ people: [] });
  }
  // One more than the rules allow where the viewer is taken out of the matches, so that cannot shorten the answer below the cap.
  const matched = await searchUsers(prisma, lookup.query, peopleFetchLimit(purpose, lookup.limit));
  const people = offeredPeople(viewer, purpose, matched)
    .slice(0, lookup.limit)
    .map((person) => ({ oid: person.oid, name: person.name, email: person.email }));
  return json({ people });
}
