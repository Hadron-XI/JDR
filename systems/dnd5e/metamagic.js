// Métamagie (Ensorceleur, docs/adr/classes/sorcerer.md chantier 2) — module
// pur, écrit à la main (même esprit que expertise.js/favored-enemy.js) : les
// 8 options RAW SRD 2014, avec leur coût en points de Sorcellerie et un
// indicateur de câblage réel vs décompte de coût seul (Careful/Distant/Subtle
// n'ont structurellement aucun effet dans ce moteur — voir le document
// source pour le détail par option).
const METAMAGIC_OPTIONS = {
  "careful-spell": { label: "Sort prudent", cost: () => 1, wired: false },
  "distant-spell": { label: "Sort distant", cost: () => 1, wired: false },
  "empowered-spell": { label: "Sort amplifié", cost: () => 1, wired: true },
  "extended-spell": { label: "Sort prolongé", cost: () => 1, wired: true },
  "heightened-spell": { label: "Sort intensifié", cost: () => 3, wired: true },
  "quickened-spell": { label: "Sort accéléré", cost: () => 2, wired: true },
  "subtle-spell": { label: "Sort discret", cost: () => 1, wired: false },
  // Coût variable (niveau du sort, minimum 1 pour un cantrip) — seule option
  // dont le coût dépend du sort lancé, pas une valeur fixe.
  "twinned-spell": { label: "Sort jumelé", cost: (spell) => Math.max(1, spell?.level ?? 1), wired: true },
};

function metamagicDefinition(id) {
  return METAMAGIC_OPTIONS[id] || null;
}

module.exports = { METAMAGIC_OPTIONS, metamagicDefinition };
