// opp2.html Alpine mixin: on-the-day help when a late pool holds up the next
// flight. The largest waiting pool takes a piste that is free now, either an
// empty one or by swapping with a smaller pool that is ready to start. The
// smaller pool can start later and still finish with its flight.
function opp2FlightDelays() {
  return {
    get flightDelaySuggestions() {
      const now = new Date();
      const nowText = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      const isDue = s => s.type === 'pool' && s.status === 'pending' && s.flight != null
        && s.scheduled_start && s.scheduled_start <= nowText && (s.strip_count || 0) <= 1;
      const label = s => (s.competition_name || '') + ' Pool ' + s.pool_number;
      const pisteName = strip => strip.name || 'Piste ' + strip.strip_number;

      const blocked = [];
      const ready = [];
      const empty = [];
      const activeReferees = new Map();
      for (const strip of this.strips) {
        const open = strip.slots.filter(s => s.status !== 'done');
        if (!open.length && strip.pools_allowed !== 0) empty.push(strip);
        for (const s of open) {
          if (s.status === 'active' && s.referee_id) activeReferees.set(s.referee_id, s);
        }
        open.forEach((slot, i) => {
          if (!isDue(slot)) return;
          if (i === 0) ready.push({ slot, strip });
          else blocked.push({ slot, strip, blocker: open[0] });
        });
      }

      blocked.sort((a, b) => (b.slot.bout_count || 0) - (a.slot.bout_count || 0));
      ready.sort((a, b) => (a.slot.bout_count || 0) - (b.slot.bout_count || 0));

      const suggestions = [];
      for (const item of blocked) {
        const refereeBusyOn = activeReferees.get(item.slot.referee_id);
        const base = {
          key: item.slot.id,
          slot: item.slot,
          text: label(item.slot) + ' (' + (item.slot.bout_count || 0) + ' bouts) is waiting on ' + pisteName(item.strip),
          refereeNote: refereeBusyOn ? 'Its referee is still on ' + label(refereeBusyOn) + '. Re-run auto-assign to replace them.' : '',
        };
        if (empty.length) {
          const target = empty.shift();
          suggestions.push({ ...base, kind: 'move', targetStrip: target, action: 'Move to ' + pisteName(target) });
          continue;
        }
        const swapIndex = ready.findIndex(r =>
          r.slot.phase_id === item.slot.phase_id && r.slot.flight === item.slot.flight
          && (r.slot.bout_count || 0) < (item.slot.bout_count || 0));
        if (swapIndex === -1) continue;
        const [partner] = ready.splice(swapIndex, 1);
        suggestions.push({
          ...base, kind: 'swap', partner: partner.slot,
          action: 'Swap with ' + label(partner.slot) + ' on ' + pisteName(partner.strip),
        });
      }
      return suggestions;
    },

    async applyFlightSuggestion(suggestion) {
      if (suggestion.kind === 'move') {
        await this.moveSlotToStrip(suggestion.slot.id, suggestion.targetStrip.id);
        return;
      }
      const r = await fetch('/api/opp2/pipeline/slots/swap', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot_a: suggestion.slot.id, slot_b: suggestion.partner.id }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        this.showNotice(d.error || 'Swap failed', true);
        return;
      }
      await this.loadStrips();
    },
  };
}
