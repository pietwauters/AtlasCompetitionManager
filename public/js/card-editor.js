'use strict';
// Cards of a bout on pool.html and de.html: small marks next to the names, and a window to add,
// change or withdraw one. Spread cardEditor() into the page's Alpine data; the page calls
// loadCards(phaseId). Load this at the end of <body>, before Alpine: it adds the window itself.
function cardEditor() {
  const OTHER = '__other__';
  const blank = () => ({ id: null, side: '', card: '', choice: '', other: '' });
  return {
    cardsByBout: {},
    cardBout: null, cardList: [], cardReasons: {}, cardForm: blank(), cardError: '', cardBusy: false,

    async loadCards(phaseId) {
      const r = await fetch('/api/bouts/cards?phase_id=' + phaseId);
      if (!r.ok) return;
      const byBout = {};
      for (const c of await r.json()) (byBout[c.bout_id] ||= []).push(c);
      this.cardsByBout = byBout;
      if (this.cardBout) this.cardList = byBout[this.cardBout.id] || [];
    },

    cardsOf(boutId, side) { return (this.cardsByBout[boutId] || []).filter((c) => c.side === side); },
    cardTitle(c) { return `${c.card} card: ${c.reason || 'no reason recorded'}`; },
    cardFencer(side) { const b = this.cardBout; return b ? `${b[side + '_last']}, ${b[side + '_first']}` : ''; },

    async openCards(bout) {
      const r = await fetch(`/api/bouts/${bout.id}/cards`);
      const data = await r.json();
      if (!r.ok) { this.showNotice(data.error || 'Could not load the cards', true); return; }
      this.cardBout = bout; this.cardList = data.cards; this.cardReasons = data.reasons;
      this.cardForm = blank(); this.cardError = '';
    },

    editCard(c) {
      const listed = !c.reason || (this.cardReasons[c.card] || []).includes(c.reason);
      this.cardForm = { id: c.id, side: c.side, card: c.card, choice: '', other: listed ? '' : c.reason };
      this.cardError = '';
      // After the list of reasons for this colour is there: a select can't show an option it lacks.
      this.$nextTick(() => { this.cardForm.choice = listed ? (c.reason || '') : OTHER; });
    },

    resetCardForm() { this.cardForm = blank(); this.cardError = ''; },

    async sendCard(method, id, body) {
      if (this.cardBusy) return;
      this.cardBusy = true; this.cardError = '';
      try {
        const r = await fetch(`/api/bouts/${this.cardBout.id}/cards${id ? '/' + id : ''}`, {
          method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
        });
        if (!r.ok) { this.cardError = (await r.json()).error || 'Could not save the card'; return; }
        this.cardForm = blank();
        await this.loadCards(this.cardBout.phase_id);
      } catch { this.cardError = 'Atlas did not answer. The card is not saved.'; }
      finally { this.cardBusy = false; }
    },

    saveCard() {
      const f = this.cardForm;
      const reason = f.choice === OTHER ? f.other : f.choice;
      return this.sendCard(f.id ? 'PATCH' : 'POST', f.id, { side: f.side, card: f.card, reason });
    },

    withdrawCard(c) {
      if (confirm(`Withdraw the ${c.card} card of ${this.cardFencer(c.side)}?`)) return this.sendCard('DELETE', c.id);
    },
  };
}

document.body.insertAdjacentHTML('beforeend', `
<div class="modal-backdrop" id="card-dialog" x-show="cardBout" style="display:none"
     @click.self="cardBout=null" @keydown.escape.window="cardBout=null">
  <div class="modal-box" style="max-width:34rem;color:var(--clr-text)">
    <h3 style="margin-top:0">Cards</h3>
    <p x-text="cardFencer('left')+' vs '+cardFencer('right')"></p>
    <p x-show="!cardList.length" style="color:var(--clr-text-muted)">No cards in this bout.</p>
    <template x-for="c in cardList" :key="c.id">
      <div class="card-line" style="display:flex;gap:.5rem;align-items:center;margin-bottom:.4rem">
        <span class="card-mark" :class="c.card" x-text="c.card[0].toUpperCase()"></span>
        <span style="flex:1"><strong x-text="cardFencer(c.side)"></strong><br>
          <span style="font-size:.85rem;color:var(--clr-text-muted)" x-text="c.reason||'No reason recorded'"></span></span>
        <button @click="editCard(c)" :disabled="cardBusy">Change</button>
        <button @click="withdrawCard(c)" :disabled="cardBusy">Withdraw</button>
      </div>
    </template>
    <h4 x-text="cardForm.id?'Change this card':'Add a card'"></h4>
    <div class="form-grid">
      <label>Fencer
        <select id="card-side" x-model="cardForm.side">
          <option value="">Choose…</option>
          <option value="left" x-text="cardFencer('left')"></option>
          <option value="right" x-text="cardFencer('right')"></option>
        </select></label>
      <label>Card
        <select id="card-colour" x-model="cardForm.card" @change="cardForm.choice=''">
          <option value="">Choose…</option>
          <option value="yellow">Yellow</option><option value="red">Red</option><option value="black">Black</option>
        </select></label>
      <label>Reason (if known)
        <select id="card-reason" x-model="cardForm.choice" :disabled="!cardForm.card">
          <option value="">Not known</option>
          <template x-for="r in (cardReasons[cardForm.card]||[])" :key="r"><option :value="r" x-text="r"></option></template>
          <option value="__other__">Other…</option>
        </select></label>
      <input id="card-other" type="text" maxlength="200" placeholder="Reason" aria-label="Other reason"
             x-show="cardForm.choice==='__other__'" x-model="cardForm.other">
    </div>
    <p style="font-size:.85rem;color:var(--clr-text-muted)">A card here does not change the score. For a red card,
      make sure the score includes the touch for the opponent.</p>
    <p class="notice-bar notice-err" x-show="cardError" x-text="cardError"></p>
    <div style="display:flex;gap:.5rem;justify-content:flex-end">
      <button class="primary" id="card-save" @click="saveCard()"
              :disabled="cardBusy||!cardForm.side||!cardForm.card" x-text="cardForm.id?'Save':'Add card'"></button>
      <button x-show="cardForm.id" @click="resetCardForm()">Don't change</button>
      <button id="card-close" @click="cardBout=null">Close</button>
    </div>
  </div>
</div>`);
