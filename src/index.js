import "dotenv/config";
import cron from "node-cron";
import {
  Client, GatewayIntentBits, ChannelType, PermissionsBitField
} from "discord.js";

import { openDb, getState, setState, migrate } from "./store.js";
import { challongeClient } from "./challonge.js";
import { registerCommands } from "./discord-commands.js";
import {
  getActiveTournamentContext,
  persistActiveContext
} from "./rotation.js";

const {
  DISCORD_TOKEN, DISCORD_GUILD_ID,
  CHALLONGE_USERNAME, CHALLONGE_API_KEY, CHALLONGE_TOURNAMENT_SLUG,
  REGISTRATION_CHANNEL_ID, ROOMS_CHANNEL_ID, BRACKET_CHANNEL_ID, RESULTS_CHANNEL_ID,
  TOURNAMENT_START_UTC, REG_CLOSE_MINUTES, RACE_TO, DB_PATH
} = process.env;

const db = openDb(DB_PATH);
migrate(db);

const challonge = challongeClient({
  username: CHALLONGE_USERNAME,
  apiKey: CHALLONGE_API_KEY
});

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

function utcMs(iso) { return new Date(iso).getTime(); }

function validateScore(score, raceTo) {
  const m = /^(\d+)-(\d+)$/.exec(score.trim());
  if (!m) return null;
  const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a === b) return null;
  if (a !== raceTo && b !== raceTo) return null;
  if (a > raceTo || b > raceTo) return null;
  return { a, b };
}

async function prepareTournamentForWeek(ctx) {
  db.prepare("UPDATE teams SET challonge_participant_id=NULL").run();
  db.prepare("DELETE FROM announced_matches WHERE scope=?").run(ctx.format);

  const tournament = await challonge.getTournament(ctx.slug);
  const state = (tournament.state || "").toLowerCase();
  const matchesCount = Number(tournament.matches_count || tournament.matchesCount || 0);
  if (state !== "pending" || matchesCount > 0) {
    await challonge.resetTournament(ctx.slug);
  }

  const participants = await challonge.listParticipants(ctx.slug);
  for (const p of participants) {
    await challonge.deleteParticipant(ctx.slug, p.id);
  }

  const remaining = await challonge.listParticipants(ctx.slug);
  if (remaining.length !== 0) {
    throw new Error(`reset incomplete for ${ctx.slug}: ${remaining.length} participants remain`);
  }
}

async function closeRegistrationAndStart() {
  const already = getState(db, "registration_closed", "0");
  if (already === "1") return;

  const ctx = getActiveTournamentContext(db, CHALLONGE_TOURNAMENT_SLUG);
  persistActiveContext(db, ctx);

  // Pull solo regs
  const regs = db.prepare("SELECT * FROM registrations ORDER BY created_at ASC").all();

  // If odd individuals -> last becomes alternate
  const alt = (regs.length % 2 === 1) ? regs[regs.length - 1] : null;
  const usable = (alt ? regs.slice(0, -1) : regs);

  // Shuffle usable list (Fisher-Yates)
  for (let i = usable.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [usable[i], usable[j]] = [usable[j], usable[i]];
  }

  // Build teams
  db.prepare("DELETE FROM teams").run();
  const insertTeam = db.prepare(`
    INSERT INTO teams(p1_discord_id,p2_discord_id,team_name,created_at)
    VALUES (?,?,?,?)
  `);

  for (let i = 0; i < usable.length; i += 2) {
    const p1 = usable[i], p2 = usable[i + 1];
    const teamName = `${p1.display_name} + ${p2.display_name}`;
    insertTeam.run(p1.discord_user_id, p2.discord_user_id, teamName, new Date().toISOString());
  }

  // Create Challonge participants = teams
  const teams = db.prepare("SELECT * FROM teams ORDER BY team_id ASC").all();
  for (const t of teams) {
    const p = await challonge.createParticipant(ctx.slug, t.team_name);
    db.prepare("UPDATE teams SET challonge_participant_id=? WHERE team_id=?").run(p.id, t.team_id);
  }

  // Start tournament
  await challonge.startTournament(ctx.slug);

  // Post bracket announcement
  const bracketCh = await client.channels.fetch(BRACKET_CHANNEL_ID);
  const lines = [];
  lines.push("**Registration closed. Teams:**");
  for (const t of teams) lines.push(`- ${t.team_name}`);
  if (alt) lines.push(`\n**Alternate (odd players):** ${alt.display_name}`);
  lines.push("\n**Bracket:** (use your Challonge link)");
  await bracketCh.send(lines.join("\n"));

  setState(db, "registration_closed", "1");
}

async function announceOpenMatches() {
  const ctx = getActiveTournamentContext(db, CHALLONGE_TOURNAMENT_SLUG);
  persistActiveContext(db, ctx);

  const matches = await challonge.listMatches(ctx.slug);
  const participants = await challonge.listParticipants(ctx.slug);
  const partById = new Map(participants.map(p => [p.id, p]));

  const roomsCh = await client.channels.fetch(ROOMS_CHANNEL_ID);

  for (const m of matches) {
    if (m.state !== "open") continue;

    const exists = db.prepare("SELECT 1 FROM announced_matches WHERE scope=? AND challonge_match_id=?").get(ctx.format, m.id);
    if (exists) continue;

    const p1 = partById.get(m.player1_id);
    const p2 = partById.get(m.player2_id);
    if (!p1 || !p2) continue;

    // Map participant -> discord users
    const team1 = db.prepare("SELECT * FROM teams WHERE challonge_participant_id=?").get(p1.id);
    const team2 = db.prepare("SELECT * FROM teams WHERE challonge_participant_id=?").get(p2.id);
    if (!team1 || !team2) continue;

    // Create private thread per match
    const thread = await roomsCh.threads.create({
      name: `match-M${m.id}`,
      autoArchiveDuration: 60,
      type: ChannelType.PublicThread
    });

    // Add members
    await thread.members.add(team1.p1_discord_id);
    await thread.members.add(team1.p2_discord_id);
    await thread.members.add(team2.p1_discord_id);
    await thread.members.add(team2.p2_discord_id);

    // Deterministic host = side A (player1) captain
    const hostId = team1.p1_discord_id;

    await thread.send(
`**Match M${m.id}**
A: ${team1.team_name}
B: ${team2.team_name}

**HOST:** <@${hostId}> (create Miracle Pool private room; mode = Free Game)

**Report result here using:**
/report match_id:${m.id} winner:A|B score:3-0|3-1|3-2`
    );

    db.prepare("INSERT INTO announced_matches(scope, challonge_match_id, thread_id, created_at) VALUES (?,?,?,?)")
      .run(ctx.format, m.id, thread.id, new Date().toISOString());
  }
}

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === "register") {
    const mp = interaction.options.getString("mp_name") || null;
    const name = interaction.member?.displayName || interaction.user.username;

    db.prepare(`
      INSERT INTO registrations(discord_user_id, display_name, mp_name, created_at)
      VALUES (?,?,?,?)
      ON CONFLICT(discord_user_id) DO UPDATE SET display_name=excluded.display_name, mp_name=excluded.mp_name
    `).run(interaction.user.id, name, mp, new Date().toISOString());

    await interaction.reply({ content: "Registered.", ephemeral: true });
  }

  if (interaction.commandName === "unregister") {
    db.prepare("DELETE FROM registrations WHERE discord_user_id=?").run(interaction.user.id);
    await interaction.reply({ content: "Unregistered.", ephemeral: true });
  }

  if (interaction.commandName === "report") {
    const ctx = getActiveTournamentContext(db, CHALLONGE_TOURNAMENT_SLUG);
    persistActiveContext(db, ctx);

    const matchId = interaction.options.getInteger("match_id");
    const winnerSide = interaction.options.getString("winner");
    const scoreStr = interaction.options.getString("score");
    const raceTo = parseInt(RACE_TO || "3", 10);

    const parsed = validateScore(scoreStr, raceTo);
    if (!parsed) {
      await interaction.reply({ content: "Invalid score. Use 3-0, 3-1, or 3-2.", ephemeral: true });
      return;
    }

    // Validate reporter belongs to match thread members by mapping match -> teams
    const matches = await challonge.listMatches(ctx.slug);
    const match = matches.find(x => x.id === matchId);
    if (!match || match.state !== "open") {
      await interaction.reply({ content: "Match not open or not found.", ephemeral: true });
      return;
    }

    const parts = await challonge.listParticipants(ctx.slug);
    const partById = new Map(parts.map(p => [p.id, p]));

    const teamA = db.prepare("SELECT * FROM teams WHERE challonge_participant_id=?").get(match.player1_id);
    const teamB = db.prepare("SELECT * FROM teams WHERE challonge_participant_id=?").get(match.player2_id);
    const allowed = new Set([teamA?.p1_discord_id, teamA?.p2_discord_id, teamB?.p1_discord_id, teamB?.p2_discord_id]);

    if (!allowed.has(interaction.user.id)) {
      await interaction.reply({ content: "You are not a player in this match.", ephemeral: true });
      return;
    }

    const winnerId = (winnerSide === "A") ? match.player1_id : match.player2_id;

    // Challonge scores_csv expects "A-B"
    const scoresCsv = `${parsed.a}-${parsed.b}`;
    await challonge.updateMatch(ctx.slug, matchId, scoresCsv, winnerId);

    // Announce in #rooms main channel
    const roomsCh = await client.channels.fetch(ROOMS_CHANNEL_ID);
    const aName = db.prepare("SELECT team_name FROM teams WHERE challonge_participant_id=?").get(match.player1_id)?.team_name;
    const bName = db.prepare("SELECT team_name FROM teams WHERE challonge_participant_id=?").get(match.player2_id)?.team_name;

    const winnerName = (winnerSide === "A") ? aName : bName;
    await roomsCh.send(`**Result (M${matchId}):** ${winnerName} won ${scoresCsv}`);

    await interaction.reply({ content: "Result submitted.", ephemeral: true });

    // Immediately announce any newly-opened matches
    await announceOpenMatches();
  }
});

client.once("ready", async () => {
  await registerCommands({
    token: DISCORD_TOKEN,
    guildId: DISCORD_GUILD_ID,
    clientId: client.user.id
  });

  // Scheduler: close registration at start-5min; then poll matches every 20s
  const start = utcMs(TOURNAMENT_START_UTC);
  const closeAt = start - (parseInt(REG_CLOSE_MINUTES || "5", 10) * 60 * 1000);

  // Poll every 10 seconds; trigger close when time passes
  setInterval(async () => {
    const now = Date.now();
    if (now >= closeAt) await closeRegistrationAndStart();
  }, 10000);

  // Poll open matches and create threads
  setInterval(async () => {
    if (getState(db, "registration_closed", "0") === "1") {
      await announceOpenMatches();
    }
  }, 20000);

  cron.schedule("0 7 * * 0", async () => {
    const ctx = getActiveTournamentContext(db, CHALLONGE_TOURNAMENT_SLUG);

    try {
      await prepareTournamentForWeek(ctx);
    } catch (err) {
      setState(db, "rotation_paused", "1");
      setState(db, "rotation_paused_reason", `weekly reset failed: ${err?.message || err}`);
      return;
    }

    setState(db, "rotation_paused", "0");
    setState(db, "rotation_paused_reason", "");
    persistActiveContext(db, ctx);
  }, { timezone: "America/Los_Angeles" });
});

client.login(DISCORD_TOKEN);
