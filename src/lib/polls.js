export function pollSlug(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function newPollOption(label = "") {
  return {
    id: crypto.randomUUID(),
    label,
  };
}

export function validatePollDraft(poll, options) {
  const title = String(poll?.title || "").trim();
  const slug = pollSlug(poll?.slug);
  const status = ["draft", "published", "closed"].includes(poll?.status) ? poll.status : "published";
  if (!title) throw new Error("Add a poll title.");
  if (!slug) throw new Error("Add a valid poll URL.");
  if (!Array.isArray(options) || options.length < 2) {
    throw new Error("Add at least two choices.");
  }
  const normalizedOptions = options.map((option) => {
    const label = String(option?.label || "").trim();
    if (!label) throw new Error("Every choice needs a label.");
    return {
      id: option?.id || crypto.randomUUID(),
      label,
    };
  });
  return {
    poll: {
      ...poll,
      title,
      slug,
      description: String(poll?.description || "").trim(),
      status,
      allow_multiple: poll?.allow_multiple === true,
    },
    options: normalizedOptions,
  };
}

export function computePollResults(options, votes) {
  const counts = new Map((options || []).map((option) => [String(option.id), 0]));
  const safeVotes = Array.isArray(votes) ? votes : [];
  let totalSelections = 0;

  safeVotes.forEach((vote) => {
    const selected = Array.isArray(vote?.option_ids) ? [...new Set(vote.option_ids.map(String))] : [];
    selected.forEach((optionId) => {
      if (counts.has(optionId)) {
        counts.set(optionId, counts.get(optionId) + 1);
        totalSelections += 1;
      }
    });
  });

  const totalVoters = safeVotes.length;
  const maxVotes = Math.max(0, ...counts.values());
  const rows = (options || []).map((option) => {
    const count = counts.get(String(option.id)) || 0;
    const percent = totalVoters > 0 ? Math.round((count / totalVoters) * 100) : 0;
    return {
      id: option.id,
      label: option.label,
      count,
      percent,
      isLeader: maxVotes > 0 && count === maxVotes,
    };
  });

  return { totalVoters, totalSelections, maxVotes, rows };
}

export function getOrCreateVoterToken(slug) {
  const key = `rai-poll-voter-${slug}`;
  try {
    const existing = window.localStorage.getItem(key);
    if (existing && existing.length >= 8) return existing;
    const created = typeof crypto?.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return typeof crypto?.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

export function readLocalVote(slug) {
  try {
    const raw = window.localStorage.getItem(`rai-poll-voted-${slug}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.optionIds) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveLocalVote(slug, optionIds) {
  try {
    window.localStorage.setItem(
      `rai-poll-voted-${slug}`,
      JSON.stringify({ optionIds, votedAt: new Date().toISOString() }),
    );
  } catch {
    /* Duplicate votes are still enforced on the server. */
  }
}

const readCount = (value) => (Array.isArray(value) ? Number(value[0]?.count || 0) : Number(value || 0));

const missingMigrationError = (error) => (
  error?.code === "PGRST202" || error?.code === "42P01" || error?.code === "PGRST205"
    ? new Error("Run supabase/migration_polls.sql in Supabase SQL Editor first.")
    : new Error(error?.message || "Poll request failed.")
);

export async function listAdminPolls(client) {
  const { data, error } = await client
    .from("polls")
    .select("*,poll_options(count),poll_votes(count)")
    .order("updated_at", { ascending: false });
  if (error) throw missingMigrationError(error);
  return (data || []).map((poll) => ({
    ...poll,
    option_count: readCount(poll.poll_options),
    vote_count: readCount(poll.poll_votes),
  }));
}

export async function readAdminPoll(client, pollId) {
  const [pollResult, optionsResult] = await Promise.all([
    client.from("polls").select("*").eq("id", pollId).single(),
    client.from("poll_options").select("*").eq("poll_id", pollId).order("position"),
  ]);
  if (pollResult.error) throw missingMigrationError(pollResult.error);
  if (optionsResult.error) throw missingMigrationError(optionsResult.error);
  return { poll: pollResult.data, options: optionsResult.data || [] };
}

export async function saveAdminPoll(client, poll, options) {
  const clean = validatePollDraft(poll, options);
  const { data, error } = await client.rpc("save_admin_poll", {
    p_poll_id: clean.poll.id || null,
    p_slug: clean.poll.slug,
    p_title: clean.poll.title,
    p_description: clean.poll.description,
    p_status: clean.poll.status,
    p_allow_multiple: clean.poll.allow_multiple,
    p_options: clean.options,
  });
  if (error) throw missingMigrationError(error);
  if (!data?.id) throw new Error("Supabase did not confirm the saved poll.");
  return data;
}

export async function updateAdminPollStatus(client, pollId, status) {
  const { data, error } = await client
    .from("polls")
    .update({ status })
    .eq("id", pollId)
    .select("id,status")
    .maybeSingle();
  if (error) throw missingMigrationError(error);
  if (String(data?.id) !== String(pollId)) throw new Error("Supabase did not confirm the status update.");
  return data;
}

export async function deleteAdminPoll(client, pollId) {
  const { data, error } = await client.from("polls").delete().eq("id", pollId).select("id").maybeSingle();
  if (error) throw missingMigrationError(error);
  if (String(data?.id) !== String(pollId)) throw new Error("Supabase did not confirm the deleted poll.");
}

export async function listPollVotes(client, pollId) {
  const { data, error } = await client
    .from("poll_votes")
    .select("id,option_ids,voted_at")
    .eq("poll_id", pollId)
    .order("voted_at", { ascending: false });
  if (error) throw missingMigrationError(error);
  return data || [];
}

export async function readPublicPoll(client, slug) {
  const { data, error } = await client
    .from("polls")
    .select("id,slug,title,description,status,allow_multiple,poll_options(id,label,position)")
    .eq("slug", slug)
    .in("status", ["published", "closed"])
    .maybeSingle();
  if (error) throw missingMigrationError(error);
  if (!data) return null;
  return {
    ...data,
    poll_options: [...(data.poll_options || [])].sort((a, b) => a.position - b.position),
  };
}

export async function submitPublicVote(client, slug, optionIds, voterToken) {
  const cleanIds = [...new Set((optionIds || []).filter(Boolean))];
  if (!cleanIds.length) throw new Error("Select a choice before voting.");
  const { data, error } = await client.rpc("submit_public_vote", {
    p_slug: slug,
    p_option_ids: cleanIds,
    p_voter_token: voterToken,
  });
  if (error) throw missingMigrationError(error);
  if (!data) throw new Error("Supabase did not confirm your vote.");
  return data;
}
