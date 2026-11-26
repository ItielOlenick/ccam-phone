/**
 * @file Speech.tsx
 * @description Hearing an agent's reply: the Listen button on a message, and the player strip above
 * the reply box (pause, stop, speed, voice) while one is heard.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { Loader2, Pause, Play, Volume2, X } from "lucide-react";
import {
  RATES,
  pauseSpeech,
  playSample,
  resumeSpeech,
  setSpeechRate,
  setSpeechVoice,
  startSpeech,
  stopSample,
  stopSpeech,
  useSpeech,
} from "../lib/speech";
import { VOICES } from "../lib/speechVoices";

const BOX =
  "inline-flex items-center gap-1 rounded-md border border-border px-2 py-1.5 text-gray-300";

/** Reads a message out; while it is heard, pauses and resumes it. `labeled` shows the word too. */
export function ListenButton({ text, labeled = false }: { text: string; labeled?: boolean }) {
  const speech = useSpeech();
  const mine = speech.text === text;
  const status = mine ? speech.status : "idle";
  const [Icon, label] =
    status === "loading"
      ? ([Loader2, "Loading"] as const)
      : status === "playing"
        ? ([Pause, "Pause"] as const)
        : status === "paused"
          ? ([Play, "Resume"] as const)
          : ([Volume2, "Listen"] as const);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        if (!mine) startSpeech(text);
        else if (status === "paused") resumeSpeech();
        else pauseSpeech();
      }}
      className={
        labeled
          ? "inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs text-gray-300"
          : "-my-1.5 inline-flex h-8 w-8 items-center justify-center rounded-md text-gray-400"
      }
    >
      <Icon className={`h-3.5 w-3.5 ${status === "loading" ? "animate-spin" : ""}`} />
      {labeled && label}
    </button>
  );
}

/** The player: shown only while a reply is heard, or when one could not be. */
export function SpeechBar() {
  const speech = useSpeech();
  const [choosing, setChoosing] = useState(false);
  /** It was playing when the voices were opened, so Cancel goes on. */
  const [goOn, setGoOn] = useState(false);
  useEffect(() => stopSpeech, []);
  useEffect(() => {
    if (!speech.text) setChoosing(false);
  }, [speech.text]);
  if (speech.error)
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-rose-400">
        <span>Can't read it out: {speech.error}</span>
        <button type="button" aria-label="Dismiss" onClick={stopSpeech} className="p-1.5">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  if (!speech.text) return null;
  const paused = speech.status === "paused";
  const rate = RATES[(RATES.findIndex((r) => r === speech.rate) + 1) % RATES.length]!;
  const voice = VOICES.find((v) => v.key === speech.voice);
  return (
    <div
      role="group"
      aria-label="Player"
      className="space-y-2 rounded-lg border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-gray-200">
          {speech.status === "loading" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Volume2 className="h-3.5 w-3.5" />
          )}
          {speech.parts > 1 ? `${speech.part} of ${speech.parts}` : "Reading"}
        </span>
        <div className="flex shrink-0 gap-1.5">
          <button type="button" onClick={paused ? resumeSpeech : pauseSpeech} className={BOX}>
            {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            {paused ? "Resume" : "Pause"}
          </button>
          <button
            type="button"
            aria-label={`Speed ${speech.rate}×`}
            onClick={() => setSpeechRate(rate)}
            className={BOX}
          >
            {speech.rate}×
          </button>
          <button
            type="button"
            aria-label={`Voice ${voice?.name}`}
            aria-expanded={choosing}
            onClick={() => {
              if (!choosing) {
                setGoOn(!paused);
                pauseSpeech();
              }
              setChoosing(!choosing);
            }}
            className={BOX}
          >
            {voice?.name}
          </button>
          <button type="button" onClick={stopSpeech} className={BOX}>
            <X className="h-3 w-3" /> Stop
          </button>
        </div>
      </div>
      {choosing && (
        <VoicePicker current={speech.voice} goOn={goOn} onDone={() => setChoosing(false)} />
      )}
    </div>
  );
}

/**
 * The voices. A tap plays a short sample; the reply goes on in that voice only when it is confirmed,
 * because making its current part again costs far more than a sample.
 */
function VoicePicker({
  current,
  goOn,
  onDone,
}: {
  current: string;
  goOn: boolean;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState(current);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => stopSample, []);
  const voice = VOICES.find((v) => v.key === picked);
  const tryVoice = async (key: string) => {
    setPicked(key);
    setError(null);
    setLoading(key);
    try {
      await playSample(key);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading((l) => (l === key ? null : l));
    }
  };
  return (
    <div className="space-y-2 pb-1">
      <div className="max-h-[32vh] space-y-2 overflow-y-auto">
        {(["Male", "Female"] as const).map((group) => (
          <div key={group} role="group" aria-label={group} className="space-y-1.5">
            <div className="font-semibold uppercase tracking-wide text-gray-400">{group}</div>
            <div className="flex flex-wrap gap-1.5">
              {VOICES.filter((v) => v.group === group).map((v) => (
                <button
                  key={v.key}
                  type="button"
                  aria-pressed={picked === v.key}
                  onClick={() => void tryVoice(v.key)}
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-sm ${
                    picked === v.key
                      ? "border-accent bg-accent/15 text-gray-100"
                      : "border-border bg-surface-1 text-gray-300"
                  }`}
                >
                  {loading === v.key && <Loader2 className="h-3 w-3 animate-spin" />}
                  {v.name}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {error && <div className="text-rose-400">Can't play the sample: {error}</div>}
      <div className="flex items-center justify-between gap-2">
        <span className="text-gray-400">{voice?.about}. Tap a voice to hear it.</span>
        <div className="flex shrink-0 gap-1.5">
          <button
            type="button"
            onClick={() => {
              stopSample();
              onDone();
              if (goOn) resumeSpeech();
            }}
            className={BOX}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              const same = picked === current;
              setSpeechVoice(picked);
              onDone();
              if (same) resumeSpeech();
            }}
            className="rounded-md bg-accent px-2.5 py-1.5 font-medium text-white"
          >
            Use {voice?.name}
          </button>
        </div>
      </div>
    </div>
  );
}
