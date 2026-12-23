import type { AryeoApiEnv } from "../env.js";
import { aryeoFetch } from "./client.js";

interface TeamMember {
  id?: string;
  is_service_provider?: boolean;
  company_user?: { full_name?: string };
}

export interface AssignedTeam {
  ids: string[];
  warning?: string;
}

/**
 * Who shoots it. Aryeo leaves an appointment unassigned unless told, so when the
 * account has exactly one service provider we assign them. With several we never
 * pick: the choice is the caller's. A failed lookup must not block a booking.
 */
export async function resolveTeam(
  env: AryeoApiEnv,
  explicit: string[] | undefined,
): Promise<AssignedTeam> {
  if (explicit !== undefined && explicit.length > 0) return { ids: explicit };

  let providers: TeamMember[];
  try {
    const response = await aryeoFetch<{ data?: TeamMember[] }>(env, {
      method: "GET",
      path: "/company-team-members",
      query: { per_page: 100 },
    });
    providers = (response?.data ?? []).filter((m) => m.is_service_provider === true && m.id);
  } catch {
    return {
      ids: [],
      warning: "Could not look up the team, so no photographer is assigned. Assign one in Aryeo.",
    };
  }

  if (providers.length === 1) return { ids: [providers[0]!.id!] };
  const names = providers.map((m) => `${m.company_user?.full_name ?? "unnamed"} (${m.id})`);
  return {
    ids: [],
    warning:
      providers.length === 0
        ? "No service provider found on the account, so no photographer is assigned."
        : `No photographer is assigned. Pass company_team_member_ids to choose: ${names.join(", ")}.`,
  };
}
