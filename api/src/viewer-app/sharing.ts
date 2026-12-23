/**
 * What is decided about showing one match in the viewer app. Normally one
 * decision. Between two of the club's own teams each has its own, and a no
 * from either stands (kontrakt-v1 section 4).
 */
import type { ViewerSharing } from "../teams.js";

export interface Decided {
  /** The match's decision, or both teams' when there is no `viewerSharingBy`. */
  viewerSharing?: ViewerSharing;
  /** By team, once two of the club's own teams have been able to decide. */
  viewerSharingBy?: Record<string, ViewerSharing>;
}

/** What the team itself has decided. */
export function decidedBy(d: Decided, teamId: string): ViewerSharing | undefined {
  return d.viewerSharingBy ? d.viewerSharingBy[teamId] : d.viewerSharing;
}

/** Of two decisions that both count. */
export function stricter(a: ViewerSharing | undefined, b: ViewerSharing | undefined): ViewerSharing | undefined {
  return a === "denied" || b === "denied" ? "denied" : a ?? b;
}

/** What others than the team have decided, also one that has since left the registry. */
export function decidedByOthers(d: Decided, teamId: string): ViewerSharing | undefined {
  return Object.entries(d.viewerSharingBy ?? {})
    .filter(([id]) => id !== teamId)
    .reduce<ViewerSharing | undefined>((all, [, one]) => stricter(all, one), undefined);
}

/**
 * The decisions after one more. `deciding`: the teams it is made for, of `own`,
 * the club's own in the match. `clean`: also drop what teams no longer in it said.
 */
export function decide(d: Decided, sharing: ViewerSharing | null, deciding: string[], own: string[], clean = false): Decided {
  if (own.length < 2 && !d.viewerSharingBy) return sharing ? { viewerSharing: sharing } : {};
  const by: Record<string, ViewerSharing> = {};
  if (d.viewerSharingBy) {
    for (const [id, one] of Object.entries(d.viewerSharingBy)) if (!clean || own.includes(id)) by[id] = one;
  } else if (d.viewerSharing) {
    for (const id of own) by[id] = d.viewerSharing;
  }
  for (const id of deciding) {
    if (sharing) by[id] = sharing;
    else delete by[id];
  }
  return { viewerSharingBy: by };
}

/** When the match gets other teams: a yes was given for those two, a no stands for the teams still in it. */
export function afterTeamChange(d: Decided, teamIds: (string | undefined)[]): Decided {
  if (d.viewerSharingBy) {
    return { viewerSharingBy: Object.fromEntries(Object.entries(d.viewerSharingBy).filter(([id, one]) => one === "denied" && teamIds.includes(id))) };
  }
  return d.viewerSharing === "denied" ? { viewerSharing: "denied" } : {};
}
