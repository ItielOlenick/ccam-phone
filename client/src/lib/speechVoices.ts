/**
 * @file speechVoices.ts
 * @description The voices a reply can be heard in (the same names as `server/lib/speech.js`).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

export interface Voice {
  key: string;
  name: string;
  about: string;
  group: "Male" | "Female";
}

const voice = (group: Voice["group"], key: string, about: string): Voice => ({
  key,
  name: key.charAt(0).toUpperCase() + key.slice(1),
  about,
  group,
});

export const VOICES: Voice[] = [
  voice("Male", "callum", "Husky, playful"),
  voice("Male", "adam", "Deep, dominant"),
  voice("Male", "brian", "Deep, resonant"),
  voice("Male", "daniel", "Newsreader"),
  voice("Male", "george", "Warm storyteller"),
  voice("Male", "eric", "Smooth, trustworthy"),
  voice("Male", "liam", "Young, energetic"),
  voice("Male", "roger", "Laid-back"),
  voice("Male", "charlie", "Deep, confident"),
  voice("Male", "chris", "Charming, natural"),
  voice("Male", "bill", "Mature, wise"),
  voice("Male", "will", "Relaxed, optimistic"),
  voice("Male", "harry", "Sharp, fierce"),
  voice("Male", "river", "Relaxed, neutral"),
  voice("Female", "lily", "Velvety"),
  voice("Female", "sarah", "Mature, reassuring"),
  voice("Female", "jessica", "Playful, bright"),
  voice("Female", "laura", "Enthusiastic, quirky"),
  voice("Female", "alice", "Clear, engaging"),
  voice("Female", "matilda", "Professional"),
  voice("Female", "aria", "Warm, husky"),
  voice("Female", "rachel", "Calm, clear"),
];

export const DEFAULT_VOICE = "callum";

/** What a voice says when it is tried. */
export const sampleOf = (v: Voice) =>
  `Hi, I'm ${v.name}. This is how I sound when I read you a reply.`;
