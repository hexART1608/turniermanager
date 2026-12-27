<script lang="ts">
  // Wann ist Schluss? Automatisch (nur Schleifchenturnier), feste Rundenzahl oder endlos.
  import * as A from '../engine/actions';
  import { type RoundMode, LIMITS, usesPools } from '../engine/types';
  import { store } from '../lib/store.svelte';
  import Stepper from './Stepper.svelte';

  const t = $derived(store.t);
  const s = $derived(t.settings);
  const ribbon = $derived(s.ribbon && usesPools(s));
  const mode = $derived<RoundMode>(s.roundMode === 'auto' && !ribbon ? 'fixed' : s.roundMode);
  const running = $derived(t.phase === 'running');
  const auto = $derived(running ? s.plannedRounds : A.ribbonRounds(t));
  const min = $derived(running ? Math.min(LIMITS.roundsMax, t.rounds.length + 1) : LIMITS.roundsMin);

  function setMode(roundMode: RoundMode) {
    // beim Wechsel von „automatisch“ auf eine feste Zahl mit der bisherigen Zahl weitermachen
    const patch = roundMode === 'fixed' && mode === 'auto' ? { roundMode, plannedRounds: auto } : { roundMode };
    store.run('Rundenzahl', x => A.updateSettings(x, patch));
  }
</script>

<div class="rounds">
  <select class="input" aria-label="Art der Rundenzahl" value={mode} onchange={e => setMode(e.currentTarget.value as RoundMode)}>
    {#if ribbon}<option value="auto">Automatisch</option>{/if}
    <option value="fixed">Feste Zahl</option>
    <option value="endless">Endlos</option>
  </select>
  {#if mode === 'fixed'}
    <Stepper label="Runden" value={s.plannedRounds} {min} max={LIMITS.roundsMax} onchange={v => store.run('Rundenzahl', x => A.updateSettings(x, { plannedRounds: v }))} />
  {:else}
    <span class="value num" aria-label="Runden">{mode === 'auto' ? auto : '∞'}</span>
  {/if}
</div>

<style>
  .rounds { display: inline-flex; align-items: center; gap: 6px; }
  select { width: auto; min-height: 40px; }
  .value { display: inline-flex; align-items: center; justify-content: center; height: 40px; min-width: 48px; padding: 0 12px; border: 1px dashed var(--border-strong); border-radius: 10px; font-weight: 700; font-size: 18px; }
</style>
