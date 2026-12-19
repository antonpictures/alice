"use client";

// Throwaway preview of the real orb with Alice's fitted 3D head inside it:
// four faces, one per call state, to check the feelings at a glance.
// Delete this folder and public/alice-head/ to remove it.
import { OpenLiveOrb } from "@/components/OpenLiveOrb";
import type { WaveOrbMood, WaveOrbState } from "@/lib/waveOrb";

const FACES: { phase: WaveOrbState; mood: WaveOrbMood | null; label: string }[] = [
  { phase: "speaking", mood: null, label: "speaking" },
  { phase: "listening", mood: "warm", label: "listening · warm" },
  { phase: "thinking", mood: "serious", label: "thinking · serious" },
  { phase: "idle", mood: "curious", label: "idle · curious" },
];

export default function AliceHeadPage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-8">
      <div className="flex flex-wrap items-center justify-center gap-10">
        {FACES.map(({ phase, mood, label }) => (
          <figure key={label} className="flex flex-col items-center gap-3">
            <OpenLiveOrb size={220} character="alice" phase={phase} mood={mood} getLevels={() => ({ mic: 0, agent: 0.4 })} />
            <figcaption className="text-caption text-muted-foreground">{label}</figcaption>
          </figure>
        ))}
      </div>
    </main>
  );
}
