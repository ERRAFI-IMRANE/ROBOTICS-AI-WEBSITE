export const RAITHON_PRESENCE_VOTERS = [
  "Hamza boudali",
  "Roumaysae Messaoudi",
  "Aya Arhzaouy",
  "Maroua Saih",
  "Fatima Ezzahra Lamghari",
  "Khadija Rakit",
  "Mouad Koudali",
  "Elhassani Said",
  "Ikram labtar",
  "Halima Rafy",
  "Abdellah aboumazi",
  "Abdellah HASKAL",
  "Adam kamal",
  "Adjeoudei Igor Aba",
  "Arhrib Salma",
  "Aya abousalama",
  "Bachiri jihane",
  "Ben Brahim khadija",
  "Fatima Ezzahra Kasmi",
  "Fatimaezzahra moustarhfir",
  "Grich Reda",
  "Hajar Merouare",
  "Ikram ait elarabi",
  "Ikram iklane",
  "Israa Belaktib",
  "Khadija Ben dioues",
  "Marwa Saat",
  "Meryem ELKHBIZI",
  "Mohamed Amine HESSAKI",
  "Mohamed kamal elghazouani",
  "Mounia Elkasimi",
  "Najwa labrouqi",
  "Nezha Labihi",
  "Nouha Ennaime",
  "Nouhaila bounoukhal",
  "Oumaima Driouch",
  "Qtayb Ismahane",
  "Rim bannour",
  "Salma Houdou",
  "Sara aboumouslim",
  "Taifi hind",
  "Yasser Elhafidi",
  "Yassine Belkhit",
  "Youness Ennems",
  "Ziyad Marjami",
];

export function pollSlug(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function newPollOption(label = "", image_url = "") {
  return {
    id: crypto.randomUUID(),
    label,
    image_url,
  };
}

export function parseVoterListText(text) {
  const seen = new Set();
  const names = [];
  String(text || "")
    .split(/\r?\n/)
    .forEach((rawLine) => {
      // Strip common list prefixes like "11. ", "11) ", "- ", "* "
      const cleaned = rawLine
        .replace(/^\s*(?:\d+\s*[.)\-:]\s*|[-*•]\s*)/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (cleaned.length < 2) return;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      names.push(cleaned);
    });
  return names;
}

export function validatePollOptionImageUrl(url) {
  const trimmed = String(url || "").trim();
  if (!trimmed) return "";
  if (!/^(https?:\/\/|\/)/i.test(trimmed)) {
    throw new Error("Choice image URL must start with https://, http://, or /.");
  }
  if (trimmed.length > 1000) {
    throw new Error("Choice image URL is too long.");
  }
  return trimmed;
}

export function validatePollDraft(poll, options, allowedVotersText = "") {
  const title = String(poll?.title || "").trim();
  const slug = pollSlug(poll?.slug);
  const status = ["draft", "published", "closed"].includes(poll?.status) ? poll.status : "published";
  const restrict_voters = poll?.restrict_voters === true;

  if (!title) throw new Error("Add a poll title.");
  if (!slug) throw new Error("Add a valid poll URL.");
  if (!Array.isArray(options) || options.length < 2) {
    throw new Error("Add at least two choices.");
  }

  const normalizedOptions = options.map((option) => {
    const label = String(option?.label || "").trim();
    if (!label) throw new Error("Every choice needs a label.");
    const image_url = validatePollOptionImageUrl(option?.image_url);
    return {
      id: option?.id || crypto.randomUUID(),
      label,
      image_url,
    };
  });

  const allowed_voters = parseVoterListText(allowedVotersText);
  if (restrict_voters && allowed_voters.length === 0) {
    throw new Error("Add at least one allowed voter name (or turn off voter restriction).");
  }

  return {
    poll: {
      ...poll,
      title,
      slug,
      description: String(poll?.description || "").trim(),
      status,
      allow_multiple: poll?.allow_multiple === true,
      restrict_voters,
    },
    options: normalizedOptions,
    allowed_voters,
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
      image_url: option.image_url || "",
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

export function saveLocalVote(slug, optionIds, voterName = "") {
  try {
    window.localStorage.setItem(
      `rai-poll-voted-${slug}`,
      JSON.stringify({ optionIds, voterName, votedAt: new Date().toISOString() }),
    );
  } catch {
    /* Duplicate votes are still enforced on the server. */
  }
}

const readCount = (value) => (Array.isArray(value) ? Number(value[0]?.count || 0) : Number(value || 0));

const missingMigrationError = (error) => {
  const msg = String(error?.message || "");
  if (
    error?.code === "PGRST202"
    || error?.code === "42P01"
    || error?.code === "42703"
    || error?.code === "PGRST205"
    || msg.includes("poll_allowed_voters")
    || msg.includes("image_url")
    || msg.includes("restrict_voters")
    || msg.includes("check_poll_voter")
  ) {
    return new Error("Run supabase/migration_polls_images_and_voters.sql in Supabase SQL Editor first.");
  }
  return new Error(msg || "Poll request failed.");
};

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
  const [pollResult, optionsResult, votersResult] = await Promise.all([
    client.from("polls").select("*").eq("id", pollId).single(),
    client.from("poll_options").select("*").eq("poll_id", pollId).order("position"),
    client.from("poll_allowed_voters").select("id,full_name,created_at").eq("poll_id", pollId).order("full_name"),
  ]);
  if (pollResult.error) throw missingMigrationError(pollResult.error);
  if (optionsResult.error) throw missingMigrationError(optionsResult.error);
  if (votersResult.error) throw missingMigrationError(votersResult.error);
  return {
    poll: pollResult.data,
    options: (optionsResult.data || []).map((opt) => ({ ...opt, image_url: opt.image_url || "" })),
    allowedVoters: votersResult.data || [],
  };
}

export async function saveAdminPoll(client, poll, options, allowedVotersText = "") {
  const clean = validatePollDraft(poll, options, allowedVotersText);
  const { data, error } = await client.rpc("save_admin_poll", {
    p_poll_id: clean.poll.id || null,
    p_slug: clean.poll.slug,
    p_title: clean.poll.title,
    p_description: clean.poll.description,
    p_status: clean.poll.status,
    p_allow_multiple: clean.poll.allow_multiple,
    p_options: clean.options,
    p_restrict_voters: clean.poll.restrict_voters,
    p_allowed_voters: clean.allowed_voters,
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
    .select("id,option_ids,allowed_voter_id,voter_name,voted_at")
    .eq("poll_id", pollId)
    .order("voted_at", { ascending: false });
  if (error) throw missingMigrationError(error);
  return data || [];
}

export async function readPublicPoll(client, slug) {
  const { data, error } = await client
    .from("polls")
    .select("id,slug,title,description,status,allow_multiple,restrict_voters,poll_options(id,label,image_url,position)")
    .eq("slug", slug)
    .in("status", ["published", "closed"])
    .maybeSingle();
  if (error) throw missingMigrationError(error);
  if (!data) return null;
  return {
    ...data,
    poll_options: [...(data.poll_options || [])]
      .map((opt) => ({ ...opt, image_url: opt.image_url || "" }))
      .sort((a, b) => a.position - b.position),
  };
}

export async function checkPollVoter(client, slug, name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) throw new Error("Enter your full name first.");
  const { data, error } = await client.rpc("check_poll_voter", {
    p_slug: slug,
    p_name: trimmed,
  });
  if (error) throw missingMigrationError(error);
  return data;
}

export async function submitPublicVote(client, slug, optionIds, voterToken, voterName = "") {
  const cleanIds = [...new Set((optionIds || []).filter(Boolean))];
  if (!cleanIds.length) throw new Error("Select a choice before voting.");
  const { data, error } = await client.rpc("submit_public_vote", {
    p_slug: slug,
    p_option_ids: cleanIds,
    p_voter_token: voterToken,
    p_voter_name: String(voterName || "").trim(),
  });
  if (error) throw missingMigrationError(error);
  if (!data) throw new Error("Supabase did not confirm your vote.");
  return data;
}
