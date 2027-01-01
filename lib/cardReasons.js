'use strict';
// The reasons an operator can choose: the same list as the e-scoresheet's, which is the only copy.
const { en: REASONS } = require('../escoresheet/data/reasons.json');

const LETTER = { foil: 'F', epee: 'E', sabre: 'S' };

function forWeapon(weapon) {
  const texts = (card) => REASONS[card].filter((r) => !r.weapons || r.weapons.includes(LETTER[weapon]));
  const repeated = texts('yellow').map((r) => REASONS.strings.repeated_group1_prefix + r.text);
  return {
    yellow: texts('yellow').map((r) => r.text),
    red:    texts('red').flatMap((r) => (r.drilldown ? repeated : [r.text])),
    black:  texts('black').map((r) => r.text),
  };
}

module.exports = { forWeapon };
