/**
 * Demo content so a fresh clone has something to read.
 * Run with `npm run seed` (or `npm run reset` to start over).
 *
 * Every seeded account shares one password. Locally it is the published default
 * below; against a remote database it must come from SEED_PASSWORD, because a
 * password printed in the repo would let anyone sign in to a public deployment.
 */
import { scryptSync, randomBytes } from "node:crypto";
import { connectionUrl, db, run, uid, now } from "../lib/db.ts";
import { countWords } from "../lib/format.ts";

// Same scheme as lib/auth.ts, inlined so this script stays free of Next imports.
function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

const LOCAL_PASSWORD = "writeslowly";
const remote = !connectionUrl().url.startsWith("file:");
if (remote && !process.env.SEED_PASSWORD) {
  console.error("Refusing to seed a remote database with the published password. Set SEED_PASSWORD.");
  process.exit(1);
}
const PASSWORD = process.env.SEED_PASSWORD || LOCAL_PASSWORD;
const DAY = 86_400_000;

const database = await db();
const existing = (await database.execute("SELECT COUNT(*) AS n FROM users")).rows[0] as unknown as {
  n: number;
};
if (Number(existing.n) > 0) {
  console.log("Database already has users — nothing seeded. Use `npm run reset` to start over.");
  process.exit(0);
}

const users = [
  { handle: "mirevale", bio: "Writing The Salt Road, a caravan novel in eleven chapters, one Sunday at a time. Formerly a hydrologist, which explains the brine. Slow replies, always read." },
  { handle: "j.oyelaran", bio: "Essays on craft, mostly about cutting things. Teaching a workshop in the spring." },
  { handle: "tovey", bio: "Lighthouses, coastlines, and the people who maintain both." },
  { handle: "anneke.ff", bio: "Short fiction. Floods recur; I've stopped apologising for it." },
  { handle: "p.harrow", bio: "Reading slowly and writing about it." },
];

const userIds = new Map<string, string>();
for (const u of users) {
  const id = uid();
  userIds.set(u.handle, id);
  await run("INSERT INTO users (id, handle, password_hash, bio, created_at) VALUES (?, ?, ?, ?, ?)",
    id, u.handle, hashPassword(PASSWORD), u.bio, now() - 200 * DAY);
}

const saltRoad = uid();
await run("INSERT INTO series (id, author_id, title, description, created_at) VALUES (?, ?, ?, ?, ?)",
  saltRoad, userIds.get("mirevale"), "The Salt Road", "A caravan novel in eleven chapters.", now() - 120 * DAY);

type Seed = {
  author: string;
  title: string;
  body: string;
  note?: string;
  genre: string;
  tags: string[];
  series?: string;
  part?: number;
  comments?: boolean;
  daysAgo: number;
};

const posts: Seed[] = [
  {
    author: "mirevale",
    title: "Low Water",
    genre: "Speculative",
    tags: ["salt-road", "slow-fiction"],
    series: saltRoad,
    part: 1,
    daysAgo: 30,
    body: `The basin had been dry for two generations, and the guild still weighed everything that crossed it as though the water might come back and ask for an accounting.

Ilya was nine the first time her father let her hold the counterweight. It was colder than she expected. Everything in the weighing house was colder than she expected, including her father, who was a warm man everywhere else and became something else entirely once he stepped onto the stone floor and picked up the ledger.

"You don't guess," he told her. "If you guess once, every number you ever write after that is also a guess."

She did not guess. That is the whole of her character, and it takes eleven chapters to find out what it costs her.`,
  },
  {
    author: "mirevale",
    title: "The Manifest",
    genre: "Speculative",
    tags: ["salt-road", "slow-fiction"],
    series: saltRoad,
    part: 2,
    daysAgo: 23,
    body: `Everything that leaves the basin is weighed twice: once by the guild, and once by whoever intends to steal from it.

Her father did both jobs and kept two ledgers in the same hand, which is a thing she did not understand until she was old enough to compare the handwriting and find no difference at all.

> The honest ledger and the other one are written by the same man. That is not hypocrisy. That is bookkeeping.

The manifest for the spring crossing listed eleven wagons. She copied it out twice, the way she had been taught, and both copies said eleven, and she thought about that for a long time afterward.`,
  },
  {
    author: "mirevale",
    title: "The Weighing House",
    genre: "Speculative",
    tags: ["salt-road", "slow-fiction"],
    series: saltRoad,
    part: 3,
    daysAgo: 14,
    body: `The blue bloom comes up in the night, and by morning it has refrozen thin enough to look like the rest of the flats.

Her father taught her to read the surface by colour. Grey for solid. Faintly blue where the brine has come up and set again over nothing. He taught her the colours and he taught her the weights and he did not teach her what to do if the blue ran ahead of the caravan in a straight line, because it had never once done that in his lifetime.

She left the weighing house for the last time on a Tuesday, with a ledger she had written herself and a count she trusted.`,
  },
  {
    author: "mirevale",
    title: "The Crust Will Hold Until It Doesn't",
    genre: "Speculative",
    tags: ["salt-road", "slow-fiction", "revision"],
    series: saltRoad,
    part: 4,
    daysAgo: 2,
    note: `This chapter took the longest of any so far. I rewrote the crossing three times before I understood that the flats are not an obstacle in this book — they're the argument. Ilya's arithmetic is the whole plot in miniature: she knows the count is wrong and decides when the others get to know it.

Content note: a non-graphic animal death near the end. If you're new here, Chapter 1 stands alone well enough; the salt only starts mattering around Chapter 3.`,
    body: `The caravan crossed the flats before dawn, when the crust still held a person's weight and the mules could be trusted not to founder. Ilya counted the wagons twice and both times came up one short, which she decided to keep to herself until the sun was up and the arithmetic could be someone else's problem.

There is a particular quiet on salt. Sound goes out and doesn't return. Fifty people and thirty animals moved across it and the loudest thing for an hour was the harness leather working against itself, a slow domestic creak, like a house settling in a season it has not seen before.

Her father had taught her to read the surface by the colour of its bloom — grey for solid, faintly blue where the brine had come up in the night and refrozen thin. He had not taught her what to do when the blue ran ahead of you in a line, straight as a drawn rule, all the way to the edge of what she could see.

By full light the missing wagon had a name, and the name had a family in it, and the family was walking near the front with no idea yet. Ilya went forward to tell them and found that she had rehearsed the sentence so many times on the way that it came out of her flat and administrative, the voice of a woman reading a manifest, and she hated herself for it and told them anyway.

The crust held. That was the thing she would remember, afterward, when people asked her about the crossing and expected the story to be about danger. It held for all of them, the whole way, and it was the counting that broke.`,
  },
  {
    author: "j.oyelaran",
    title: "Notes Toward a Quieter Sentence",
    genre: "Essay",
    tags: ["craft", "revision"],
    daysAgo: 4,
    note: "Written for a workshop and cleaned up afterward. The example in the third section is my own worst paragraph, reproduced without mercy.",
    body: `I have been rewriting the same paragraph for eleven days, and the paragraph is not better, but I am.

What I keep removing is the part where I explain the feeling instead of building the room the feeling happens in. It is always the same sentence. It always arrives late in the paragraph, wearing the costume of a conclusion, and it always says something like *and she realised then how much she had lost*.

The reader realised it four sentences ago. You are not telling them. You are checking that they did their homework.

## What survives

- The concrete noun
- The thing that happened
- The sentence that is shorter than the one before it

Everything else is scaffolding, and scaffolding comes down.`,
  },
  {
    author: "tovey",
    title: "Housekeeping at the End of the Pier",
    genre: "Memoir",
    tags: ["coastal"],
    comments: false,
    daysAgo: 5,
    note: "I've turned comments off on this one. It's about my grandmother and I'd rather just have it sit there.",
    body: `My grandmother kept the lighthouse for thirty-one years and never once described it as lonely. She described it as work, which is a different thing, and she was suspicious of anyone who confused the two.

There was a logbook. There was always a logbook. Weather at six, weather at noon, weather at six again, and a column at the right-hand side for anything else, which in three decades she filled in perhaps forty times.

One of the entries says only: *whale, close in, twice around.*

I have thought about that entry more than almost anything else anyone in my family has ever written down. She had a whole column for the extraordinary and she used it like a woman who intended to be believed.`,
  },
  {
    author: "anneke.ff",
    title: "Seventeen Ways of Saying the River Rose",
    genre: "Literary fiction",
    tags: ["flood", "slow-fiction"],
    daysAgo: 6,
    body: `The water came up to the second step and stopped, as if reading the house's terms.

We stood at the window in the dark and took turns naming what floated past, which is how a family keeps a flood from becoming a silence. A crate. Someone's gate. A chair we agreed was the Pemberton's and later found out was not.

My mother said the river was *taking an interest*. My father said it was *doing what rivers do*. My brother, who was six, said it was *coming to the house on purpose*, and he was the only one of us who slept badly, and he was the only one of us who had understood the situation correctly.

By morning it had gone down four inches and left a line on the wall that we did not paint over for nine years.`,
  },
  {
    author: "p.harrow",
    title: "A Short Defense of Reading Slowly",
    genre: "Essay",
    tags: ["reading", "craft"],
    daysAgo: 8,
    body: `Speed is a fine thing to want from a train. It is a strange thing to want from a sentence someone spent a winter arranging for you.

I read eleven books last year. I could tell you what happens in all of them.

---

The number is not the point, and I resent that I felt the need to give it. But it is the first thing anyone asks, and the asking tells you what we have decided reading is for.`,
  },
];

const postIds: string[] = [];
for (const p of posts) {
  const id = uid();
  postIds.push(id);
  const ts = now() - p.daysAgo * DAY;
  await run(
    `INSERT INTO posts (id, author_id, series_id, part_no, title, body, note, genre, visibility,
                        comments_enabled, word_count, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'public', ?, ?, ?, ?, ?)`,
    id, userIds.get(p.author), p.series ?? null, p.part ?? null, p.title, p.body,
    p.note ?? "", p.genre, p.comments === false ? 0 : 1, countWords(p.body), ts, ts, ts,
  );
  for (const tag of p.tags) {
    await run("INSERT OR IGNORE INTO post_tags (post_id, tag) VALUES (?, ?)", id, tag);
  }
}

// Comments on the newest Salt Road chapter — including a nested exchange.
const ch4 = postIds[3];
const c1 = uid();
await run("INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
  c1, ch4, userIds.get("tovey"),
  `"It was the counting that broke" is doing so much work. I went back to Chapter 2 to check the manifest scene and it pays off exactly — the flat administrative voice when she delivers the news is the same voice she used to read the count.`,
  now() - 40 * 60_000);

const c2 = uid();
await run("INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  c2, ch4, userIds.get("mirevale"), c1,
  "That's the whole chapter, yes. I cut a paragraph where she notices it herself; it was better letting the reader catch it.",
  now() - 22 * 60_000);

await run("INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  uid(), ch4, userIds.get("tovey"), c2,
  "Good instinct. It would have closed the door on it.",
  now() - 8 * 60_000);

await run("INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  uid(), ch4, userIds.get("anneke.ff"), c1,
  "The blue line running ahead of them is the best image in the series so far.",
  now() - 15 * 60_000);

await run("INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
  uid(), ch4, userIds.get("p.harrow"),
  `Reading this one slowly, over two mornings. It rewards that. The harness leather creaking "like a house settling in a season it has not seen before" stayed with me all day.`,
  now() - 3 * 3_600_000);

await run("INSERT INTO comments (id, post_id, author_id, parent_id, body, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
  uid(), postIds[4], userIds.get("mirevale"),
  "The scaffolding line is going above my desk.",
  now() - 2 * DAY);

// Follows and reactions.
const follow = (a: string, b: string) =>
  run("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)",
    userIds.get(a), userIds.get(b), now() - 10 * DAY);
await follow("tovey", "mirevale");
await follow("p.harrow", "mirevale");
await follow("anneke.ff", "mirevale");
await follow("mirevale", "j.oyelaran");
await follow("j.oyelaran", "tovey");
await follow("p.harrow", "j.oyelaran");

const react = (postIdx: number, handle: string, kind: string) =>
  run("INSERT OR IGNORE INTO reactions (post_id, user_id, kind) VALUES (?, ?, ?)",
    postIds[postIdx], userIds.get(handle), kind);
await react(3, "tovey", "held");
await react(3, "p.harrow", "held");
await react(3, "anneke.ff", "beautiful");
await react(3, "j.oyelaran", "think");
await react(4, "mirevale", "think");
await react(4, "p.harrow", "think");
await react(6, "tovey", "beautiful");
await react(5, "anneke.ff", "held");

// A working project on mirevale's desk, with a nested tree and notes.
const projectId = uid();
await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)",
  projectId, userIds.get("mirevale"), "The Salt Road", now() - 120 * DAY);

const doc = async (title: string, body: string, position: number, isNote = 0, parent: string | null = null) => {
  const id = uid();
  await run(
    `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, projectId, parent, title, body, position, isNote, now(), now(),
  );
  return id;
};

await doc("Front matter", "A caravan novel in eleven chapters.\n\nFor my father, who counted.", 0);
const partOne = await doc("Part One — The Basin", "The first four chapters, before the crossing.", 1);
await doc("Chapter 1 · Low Water", posts[0].body, 0, 0, partOne);
await doc("Chapter 2 · The Manifest", posts[1].body, 1, 0, partOne);
await doc("Chapter 3 · The Weighing House", posts[2].body, 2, 0, partOne);
await doc("Chapter 4 · The Crust Will Hold", posts[3].body, 3, 0, partOne);
const partTwo = await doc("Part Two — The Flats", "The crossing and what comes after.", 2);
await doc("Chapter 5 · Brine and Interest", "Draft. She reaches the far edge and the guild is already there.", 0, 0, partTwo);
await doc("Chapter 6 · The Blue Line", "Notes only so far.", 1, 0, partTwo);

await doc("Ilya — voice notes",
  "Flat, administrative when frightened. Never raises her voice; the register drops instead.\n\nSee [[Chapter 4 · The Crust Will Hold]] for the clearest instance.", 0, 1);
await doc("Salt chemistry (research)",
  "Refrozen brine will not carry a mule. Bloom colour is the only field test.\n\nUsed in [[Chapter 3 · The Weighing House]] and [[Chapter 4 · The Crust Will Hold]].", 1, 1);
await doc("Cut paragraphs",
  "From [[Chapter 4 · The Crust Will Hold]] — the moment where Ilya notices her own voice. Cut deliberately; the reader gets there first.", 2, 1);

console.log(`Seeded ${users.length} writers, ${posts.length} pieces, and one working project.`);
console.log(`Sign in as any handle (mirevale, tovey, …) with ${process.env.SEED_PASSWORD ? "SEED_PASSWORD" : `the password: ${PASSWORD}`}`);
