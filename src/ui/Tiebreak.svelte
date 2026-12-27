<script lang="ts">
  // Vor der Siegerehrung: Gleichstand auf den Plätzen 1–3 mit Entscheidungsspielen auflösen.
  import * as A from '../engine/actions';
  import { openTies } from '../engine/ranking';
  import { type Pool, type Side, type TieMatch, usesPools } from '../engine/types';
  import { dialogs } from '../lib/dialog.svelte';
  import { playerMap, teamLabel } from '../lib/names';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  const t = $derived(store.t);
  const pools = $derived(usesPools(t.settings));
  const names = $derived(playerMap(t));
  const matches = $derived(t.tiebreak?.matches ?? []);
  const views = $derived<{ pool: Pool | undefined; label: string }[]>(
    pools ? [{ pool: undefined, label: 'Gesamt' }, { pool: 1, label: t.settings.poolLabels[0] }, { pool: 2, label: t.settings.poolLabels[1] }] : [{ pool: undefined, label: 'Gesamt' }],
  );
  let pool = $state<Pool | undefined>(undefined);
  const ties = $derived(openTies(t, pool));
  const everyone = $derived([...t.players].sort((a, b) => a.name.localeCompare(b.name, 'de')));

  /** Einen Platz neu besetzen; steht der Spieler schon im Spiel, tauschen beide. */
  function place(m: TieMatch, i: number, side: Side, slot: number, id: number) {
    const teams = { A: [...m.teamA], B: [...m.teamB] };
    const old = teams[side][slot]!;
    for (const s of ['A', 'B'] as const) teams[s] = teams[s].map(x => (x === id ? old : x));
    teams[side][slot] = id;
    store.run('Entscheidungsspiel ändern', x => A.setTieTeams(x, i, teams.A, teams.B));
  }

  function toggleDoubles(m: TieMatch, i: number) {
    if (m.teamA.length === 2) return store.run('Einzel', x => A.setTieTeams(x, i, m.teamA.slice(0, 1), m.teamB.slice(0, 1)));
    const free = everyone.filter(p => p.active && !m.teamA.includes(p.id) && !m.teamB.includes(p.id));
    // Partner möglichst aus dem anderen Topf
    const partner = (id: number) => {
      const k = Math.max(0, pools ? free.findIndex(p => p.pool !== names.get(id)?.pool) : 0);
      return free.splice(k, 1)[0]!.id;
    };
    store.run('Doppel', x => A.setTieTeams(x, i, [m.teamA[0]!, partner(m.teamA[0]!)], [m.teamB[0]!, partner(m.teamB[0]!)]));
  }
  async function resume() {
    if (matches.length) {
      const ok = await dialogs.confirm({ title: 'Weiterspielen?', text: 'Die Entscheidungsspiele werden dabei verworfen, weil sich die Rangliste noch ändert.', confirm: 'Weiterspielen' });
      if (!ok) return;
    }
    store.run('Weiterspielen', x => A.resume(x));
  }
  const canDouble = $derived(t.players.filter(p => p.active).length >= 4);
</script>

{#snippet team(m: TieMatch, i: number, side: Side)}
  {@const ids = side === 'A' ? m.teamA : m.teamB}
  <div class="team" class:won={m.winner === side} class:lost={m.winner && m.winner !== side}>
    <div class="slots">
      {#each ids as id, slot (slot)}
        <select class="input" aria-label="Spiel {i + 1}, {side === 'A' ? 'links' : 'rechts'}, Spieler {slot + 1}" value={id} onchange={e => place(m, i, side, slot, Number(e.currentTarget.value))}>
          {#each everyone as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
        </select>
      {/each}
    </div>
    <button class="btn btn-sm" class:btn-primary={m.winner === side} aria-pressed={m.winner === side} aria-label="Sieg für {teamLabel(names, ids)}"
      onclick={() => store.run(m.winner === side ? 'Ergebnis löschen' : 'Sieger eintragen', x => A.setTieWinner(x, i, m.winner === side ? null : side))}>
      <Icon name="trophy" size={14} /> Sieg
    </button>
  </div>
{/snippet}

<section class="tb">
  <div class="hero">
    <p class="eyebrow">Vor der Siegerehrung</p>
    <h1>Entscheidungsspiele</h1>
    <p class="muted">Sie entscheiden nur über die Reihenfolge der Gleichplatzierten und zählen nicht als normale Siege.</p>
  </div>

  {#if pools}
    <div class="seg" role="tablist">
      {#each views as v (v.label)}
        {@const n = openTies(t, v.pool).length}
        <button role="tab" aria-selected={pool === v.pool} class:on={pool === v.pool} onclick={() => (pool = v.pool)}>{v.label}{#if n} <span class="n num">{n}</span>{/if}</button>
      {/each}
    </div>
  {/if}

  <div class="card box">
    <h2>Gleichstand auf den Plätzen 1–3</h2>
    {#each ties as g (g.ids.join())}
      {@const games = (g.ids.length * (g.ids.length - 1)) / 2}
      <div class="tie">
        <span class="rank num">{g.rank}</span>
        <span class="who">{g.ids.map(id => names.get(id)?.name).join(' · ')}</span>
        {#if g.pending}
          <span class="chip chip-warning">Ergebnis fehlt noch</span>
        {:else}
          <button class="btn btn-sm btn-primary" onclick={() => store.run('Entscheidungsspiele ansetzen', x => A.addTieMatches(x, g.ids))}>
            <Icon name="plus" size={14} /> {g.stage > 1 ? 'Nochmal stechen' : 'Stechen'}{games > 1 ? ` · jeder gegen jeden` : ''}
          </button>
        {/if}
      </div>
    {:else}
      <p class="alert alert-info"><Icon name="check" size={17} /> Kein Gleichstand{pools ? ' in dieser Wertung' : ''}, die Plätze 1–3 sind klar.</p>
    {/each}
  </div>

  {#if matches.length}
    <div class="card box">
      <h2>Spiele</h2>
      <ol>
        {#each matches as m, i (i)}
          <li>
            {@render team(m, i, 'A')}
            <span class="vs">gegen</span>
            {@render team(m, i, 'B')}
            <div class="tools">
              <button class="btn btn-ghost btn-sm" disabled={m.teamA.length === 1 && !canDouble} onclick={() => toggleDoubles(m, i)}>{m.teamA.length === 1 ? 'als Doppel' : 'als Einzel'}</button>
              <button class="btn btn-ghost btn-icon btn-sm" aria-label="Spiel {i + 1} entfernen" onclick={() => store.run('Entscheidungsspiel entfernen', x => A.removeTieMatch(x, i))}><Icon name="trash" size={14} /></button>
            </div>
          </li>
        {/each}
      </ol>
    </div>
  {/if}

  <div class="actions">
    <button class="btn" onclick={resume}><Icon name="play" /> Weiterspielen</button>
    <button class="btn btn-primary btn-lg" onclick={() => store.run('Zur Siegerehrung', x => A.setTiebreakOpen(x, false))}><Icon name="trophy" /> {matches.length || !ties.length ? 'Zur Siegerehrung' : 'Ohne Stechen zur Siegerehrung'}</button>
  </div>
</section>

<style>
  .tb { display: flex; flex-direction: column; align-items: center; gap: 20px; padding-top: 10px; }
  .hero { text-align: center; }
  .hero h1 { font-size: clamp(34px, 5vw, 54px); font-weight: 800; }
  .hero p { margin: 4px 0; }
  .seg { display: inline-flex; padding: 3px; border-radius: 11px; background: var(--surface-2); border: 1px solid var(--border); }
  .seg button { border: 0; background: none; padding: 7px 15px; border-radius: 8px; font-weight: 600; color: var(--fg-muted); cursor: pointer; }
  .seg button.on { background: var(--surface-3); color: var(--fg); }
  .n { margin-left: 4px; padding: 1px 7px; border-radius: 999px; background: var(--warning-soft); color: var(--warning); font-size: 12px; }
  .box { width: 100%; max-width: 960px; padding: 18px 20px; display: flex; flex-direction: column; gap: 8px; }
  .box h2 { font-size: 22px; }
  .tie { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border-radius: 12px; background: var(--surface-2); }
  .rank { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: 50%; background: var(--accent-soft); color: var(--accent); font-weight: 800; }
  .who { flex: 1; min-width: 180px; font-weight: 600; font-size: 17px; overflow-wrap: anywhere; }
  ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 10px 12px; border-radius: 12px; background: var(--surface-2); }
  .team { display: flex; align-items: center; gap: 8px; }
  .team.lost { opacity: 0.6; }
  .slots { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .slots .input { width: 100%; }
  .vs { font-size: 12px; text-transform: uppercase; color: var(--fg-faint); }
  .tools { display: flex; align-items: center; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; align-items: center; }
  @media (max-width: 700px) { li { grid-template-columns: minmax(0, 1fr); } }
</style>
