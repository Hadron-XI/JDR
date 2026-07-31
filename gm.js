// Maître du Jeu IA — appels au fournisseur MJ actif (Claude ou Ollama, voir
// mj-providers/) + parsing des balises de réponse.

const mjProviders = require("./mj-providers");
const {
  gameState,
  saveState,
  nextInstanceId,
  startCombat,
  endCombat,
  applyCombatDamage,
  computePlayerArmorClass,
  getActiveCombatParticipant,
  getEquippedWeapon,
  enterDyingState,
  clearDeathSaveState,
  syncCombatParticipantHp,
  applyHeal,
  breakConcentration,
} = require("./game-state");
const legerSystem = require("./systems/leger");
const dnd5eSystem = require("./systems/dnd5e");
const dnd5eData = require("./systems/dnd5e/data");
const dnd5eRules = require("./systems/dnd5e/rules-engine");

const ITEMS = legerSystem.getItems();

const MAX_TOKENS = 1024;

// Bornage de l'historique brut envoyé à Claude — au-delà de HISTORY_CONDENSE_AT
// messages, les plus anciens sont condensés dans gameState.historySummary et
// retirés de gameState.history (voir maybeCondenseHistory()).
const HISTORY_KEEP_RECENT = 16;
const HISTORY_CONDENSE_AT = 24;
const SUMMARY_MAX_TOKENS = 500;

// Construit le tableau de blocs `systemBlocks` ({text, cache})[] consommé par
// le fournisseur MJ actif (voir mj-providers/, complete()). Aiguille selon le
// système actif — la branche léger produit un texte inchangé caractère pour
// caractère par rapport à avant l'introduction de dnd5e (non-régression),
// juste enveloppé dans un bloc unique.
//
// dnd5e : séparé en deux blocs pour que le cache de prompt (cache_control,
// géré en interne par mj-providers/anthropic.js) reste valide pendant un
// combat. Le bloc stable (roster sans PV/CA, scénario, style, règles, format
// de réponse) porte cache: true et ne change quasi jamais en combat. Le bloc
// volatile (PV/CA par joueur + état du combat) change à presque chaque tour
// et est volontairement laissé hors cache — son volume est faible, le
// facturer plein tarif à chaque appel est préférable à invalider tout le
// préfixe caché. Ollama n'a pas de notion de cache : les deux blocs sont
// simplement concaténés (voir mj-providers/ollama.js). Voir
// docs/plans/optimisation-cache-prompt-combat.md.
function buildSystemPrompt() {
  if (gameState.systemId === "dnd5e") {
    const blocks = [{ text: buildDnd5eSystemStableBlock(), cache: true }];
    const volatile = buildDnd5eSystemVolatileBlock();
    if (volatile) blocks.push({ text: volatile, cache: false });
    return blocks;
  }
  return [{ text: buildLegerSystemPrompt(), cache: true }];
}

function buildLegerSystemPrompt() {
  const players = Object.values(gameState.players);
  const playerDescs = players
    .map((p) => {
      const stats = Object.entries(p.stats)
        .map(([k, v]) => `${k.slice(0, 3).toUpperCase()} ${v}`)
        .join(", ");
      const equippedDesc = (p.inventory || [])
        .filter((inst) => inst.equipped)
        .map((inst) => {
          const it = ITEMS[inst.itemId];
          if (!it) return null;
          if (it.category === "arme") return `${it.name} (dégâts ${it.damageAmount} ${it.damageType})`;
          if (it.category === "armure") return `${it.name} (réduction ${it.damageReduction})`;
          if (it.category === "anneau") return `${it.name} (${it.effect})`;
          return it.name;
        })
        .filter(Boolean)
        .join(", ");
      return `- ${p.name} joue le ${p.character} ${p.emoji} (${stats}, PV ${p.maxHp}) — faille : ${p.flaw || "inconnue"}${equippedDesc ? ` — équipé : ${equippedDesc}` : ""}`;
    })
    .join("\n");

  const rollNames = players.map((p) => p.name).join("/");

  const scenario = gameState.scenario || {};

  return `Tu es le Maître du Jeu d'un jeu de rôle médiéval-fantastique textuel coopératif à ${players.length} joueur(s).
Le scénario s'appelle "${scenario.title || "Aventure inconnue"}".

PERSONNAGES :
${playerDescs}

${gameState.historySummary ? `RÉSUMÉ DES ÉVÉNEMENTS PRÉCÉDENTS :\n${gameState.historySummary}\n` : ""}
SCÉNARIO :
${scenario.gmPrompt || ""}

STYLE NARRATIF :
- Ton décalé, absurde, humoristique mais sans être lourd
- Les ennemis sont pathétiques mais vaguement dangereux
- Rigobert est dramatique, incompétent, susceptible
- Exploite les failles comiques des personnages à chaque occasion
- Décris les échecs de manière hilarante
- Les jets de dés ratés donnent lieu à des situations humiliantes mais sans danger mortel

${legerSystem.buildRulesPromptFragment(gameState)}

FIN DE PARTIE :
Quand la cloche est récupérée, termine ta réponse par la balise : [FIN]

FORMAT DE RÉPONSE :
- Narration vivante, 3-6 phrases maximum par réponse pour rester dynamique
- Si un jet est requis, dis-le à la fin : "[JET D20 REQUIS — ${rollNames}]"
- Reste cohérent avec le résumé et l'historique récent de la partie`;
}

// Décrit l'état du combat en cours (vide hors combat) pour que le MJ IA
// connaisse l'ordre d'initiative et le tour actif sans avoir à le déduire.
function buildCombatStatusBlock() {
  const combat = gameState.combat;
  if (!combat.active) return "";
  const lines = combat.participants.map((p) => {
    const current = combat.order[combat.currentIndex] === p.id;
    let status = "";
    if (p.kind === "monster" && p.hp <= 0) {
      status = " — mort, hors combat";
    } else if (p.kind === "player") {
      const player = gameState.players[p.id];
      if (player && !player.alive) status = " — mort";
      else if (player?.stable) status = " — inconscient, stabilisé";
      else if (player?.dying) status = " — inconscient, agonisant (jets de sauvegarde contre la mort en cours, gérés par le serveur)";
    }
    // Effets actifs (phase 16) — pour que le MJ sache qu'une cible est déjà
    // sous Bless/Entravé/etc. sans avoir à le déduire de l'historique.
    const effectsLabel = p.activeEffects?.length
      ? ` [${p.activeEffects.map((e) => `${e.label} (${e.roundsRemaining})`).join(", ")}]`
      : "";
    return `${current ? "→ " : "  "}${p.name} (id: ${p.id}, ${p.kind === "player" ? "joueur" : "monstre"}) — PV ${p.hp}/${p.hpMax}, CA ${p.ac}${status}${effectsLabel}${current ? " — TOUR ACTUEL" : ""}`;
  });
  return `COMBAT EN COURS — Round ${combat.round} :\n${lines.join("\n")}\n`;
}

// Bloc stable du system prompt dnd5e : tout ce qui ne change pas (ou très
// rarement) pendant un combat — roster sans PV/CA courants, résumé,
// scénario, style, règles, format de réponse. Porte le marqueur de cache
// (voir buildSystemPrompt()), doit donc rester identique d'un tour à l'autre
// en combat pour que la lecture de cache fonctionne.
function buildDnd5eSystemStableBlock() {
  const players = Object.values(gameState.players);
  const classesCatalog = dnd5eSystem.getClasses();
  const equipmentCatalog = dnd5eSystem.getItems();

  const playerDescs = players
    .map((p) => {
      const className = classesCatalog[p.classId]?.name || p.classId;
      const equippedDesc = (p.inventory || [])
        .filter((inst) => inst.equipped)
        .map((inst) => equipmentCatalog[inst.itemId]?.name)
        .filter(Boolean)
        .join(", ");
      return `- ${p.name}, ${className} niveau ${p.level}${p.subclass ? ` — sous-classe : ${p.subclass}` : ""}${equippedDesc ? ` — équipé : ${equippedDesc}` : ""}${p.personalQuest ? ` — quête personnelle : ${p.personalQuest}` : ""}`;
    })
    .join("\n");

  const rollNames = players.map((p) => p.name).join("/");
  const scenario = gameState.scenario || {};

  return `Tu es le Maître du Jeu d'une campagne de jeu de rôle médiéval-fantastique D&D 5E textuelle et coopérative à ${players.length} joueur(s).
La campagne s'appelle "${scenario.title || "Campagne sans titre"}".

PERSONNAGES :
${playerDescs}

${gameState.historySummary ? `RÉSUMÉ DES ÉVÉNEMENTS PRÉCÉDENTS :\n${gameState.historySummary}\n` : ""}
SCÉNARIO :
${scenario.gmPrompt || ""}

STYLE NARRATIF :
- Ton médiéval-fantastique classique, immersif, avec du rythme dans les scènes d'action
- Les adversaires sont dangereux mais justes — pas de coup fourré arbitraire
- Décris les conséquences des jets de façon vivante, sans jamais inventer toi-même un résultat chiffré

${dnd5eSystem.buildRulesPromptFragment(gameState)}

FIN DE CAMPAGNE :
Si l'objectif de cette session/quête est atteint, tu peux terminer ta réponse par la balise [FIN].

FORMAT DE RÉPONSE :
- Narration vivante, 3-6 phrases maximum par réponse pour rester dynamique
- Si une action d'un joueur (hors attaque en combat, joueur comme monstre) nécessite un jet, dis-le à la fin : "[JET D20 REQUIS — ${rollNames}]"
- Reste cohérent avec le résumé et l'historique récent de la partie`;
}

// Bloc volatile du system prompt dnd5e : PV/CA courants de chaque joueur +
// état du combat en cours. Change à presque chaque tour en combat — jamais
// marqué pour le cache (voir buildSystemPrompt()), regénéré et facturé plein
// tarif à chaque appel, volume faible donc acceptable.
function buildDnd5eSystemVolatileBlock() {
  const players = Object.values(gameState.players);
  const pvCaLines = players
    .map((p) => `- ${p.name} : PV ${p.hp}/${p.maxHp}, CA ${computePlayerArmorClass(p)}`)
    .join("\n");
  const combatBlock = buildCombatStatusBlock();

  return `PV/CA ACTUELS DES PERSONNAGES :\n${pvCaLines}\n\n${combatBlock}`;
}

// --- Bornage de l'historique --------------------------------------------

/**
 * Condense les échanges les plus anciens dans gameState.historySummary et
 * tronque gameState.history aux HISTORY_KEEP_RECENT derniers messages, si le
 * seuil HISTORY_CONDENSE_AT est dépassé. Réduit le volume de tokens bruts
 * retraité à chaque tour pour les parties qui durent longtemps.
 */
async function maybeCondenseHistory() {
  if (gameState.history.length <= HISTORY_CONDENSE_AT) return;

  const toCondense = gameState.history.slice(0, gameState.history.length - HISTORY_KEEP_RECENT);
  const transcript = toCondense
    .map((m) => `${m.role === "user" ? "JOUEUR" : "MJ"} : ${m.content}`)
    .join("\n");

  const prompt = `Voici le résumé actuel de la partie (peut être vide) :
${gameState.historySummary || "(aucun résumé pour l'instant)"}

Voici les échanges suivants à intégrer :
${transcript}

Rédige un résumé condensé (10-15 lignes maximum) de l'ensemble de la partie jusqu'ici, en français, en conservant : les points d'intrigue importants, l'état des PV/objets/quêtes, et les faits marquants pour la cohérence narrative. Ne pas inclure de balises techniques ni de mise en forme, juste du texte.`;

  // Toujours résumé par Claude, quel que soit le fournisseur MJ actif pour la
  // narration — voir docs/plans/integration-mj-local-ollama.md : la qualité
  // du résumé (qui alimente tous les tours suivants via gameState.historySummary)
  // ne doit pas dépendre du modèle local choisi, et le volume d'appels reste
  // marginal (occasionnel, au-delà de HISTORY_CONDENSE_AT messages).
  const { text } = await mjProviders.anthropic.complete({
    messages: [{ role: "user", content: prompt }],
    maxTokens: SUMMARY_MAX_TOKENS,
  });

  gameState.historySummary = text.trim();
  gameState.history = gameState.history.slice(-HISTORY_KEEP_RECENT);

  console.log(`[CONDENSE] historique réduit à ${gameState.history.length} messages, résumé mis à jour`);
}

// --- Appel API -------------------------------------------------------------

/**
 * Demande au MJ une narration en réponse à une action joueur.
 * @param {string} action - le texte d'action saisi par le joueur
 * @param {object} player - l'objet joueur (state.players[id])
 * @param {{die: string, value: number} | null} diceResult
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort
 * sélectionné structurellement (dnd5e), voir /action dans server.js — permet
 * à resolvePlayerAttack/resolvePlayerSpellSave de résoudre l'attaque avec les
 * caractéristiques du sort plutôt que l'arme équipée.
 * @returns {Promise<string>} la narration brute (avec balises)
 */
async function askGM(action, player, diceResult = null, castSpell = null, smiteSlotLevel = null, stunningStrike = false) {
  await maybeCondenseHistory();

  let userMessage = `${playerActionLabel(player)} : ${action}`;
  if (diceResult) {
    userMessage += `\n[Résultat du dé : ${diceResult.die} → ${diceResult.value}]`;
  }
  // Résumé des PV de tous les joueurs pour que le MJ reste cohérent.
  const pvStatus = Object.values(gameState.players)
    .map((p) => `${p.name}: ${p.hp}/${p.maxHp}`)
    .join(" | ");
  userMessage += `\n[PV actuels — ${pvStatus}]`;

  const provider = mjProviders.getProvider(gameState.mjProviderId || "anthropic");
  const { text, usage } = await provider.complete({
    systemBlocks: buildSystemPrompt(),
    messages: [...gameState.history, { role: "user", content: userMessage }],
    maxTokens: MAX_TOKENS,
  });
  logProviderUsage(provider.id, usage);

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  parseTags(text, castSpell);
  saveState();

  let finalText = text;
  // Combat (dnd5e) : le MJ vient de désigner une/des cible(s) via
  // [CIBLE:...], [CIBLES:...] ou [CIBLES SOIN:...] pendant le tour de ce
  // joueur — voir resolvePlayerAttack() (arme ou sort à jet d'attaque, une
  // cible), resolvePlayerSpellSave() (sort à jet de sauvegarde, une ou
  // plusieurs cibles) et resolvePlayerSpellHeal() (sort de soin, phase 15).
  if (gameState.pendingPlayerAttack) {
    const { targetId } = gameState.pendingPlayerAttack;
    gameState.pendingPlayerAttack = null;
    finalText += resolvePlayerAttack(player, targetId, castSpell, smiteSlotLevel, stunningStrike);
  } else if (gameState.pendingPlayerSpellTargets) {
    const targetIds = gameState.pendingPlayerSpellTargets;
    gameState.pendingPlayerSpellTargets = null;
    finalText += resolvePlayerSpellSave(player, targetIds, castSpell);
  } else if (gameState.pendingPlayerHealTargets) {
    const targetIds = gameState.pendingPlayerHealTargets;
    gameState.pendingPlayerHealTargets = null;
    finalText += resolvePlayerSpellHeal(player, targetIds, castSpell);
  } else if (gameState.pendingSkillCheck) {
    const { player: skillPlayerId, skillId, dc } = gameState.pendingSkillCheck;
    gameState.pendingSkillCheck = null;
    finalText += resolveGenericSkillCheck(gameState.players[skillPlayerId], skillId, dc);
    // Animation de dé cosmétique côté client (phase 5) : le vrai jet est déjà
    // résolu ci-dessus, ce d20 décoratif rediffusé en dice_roll (server.js)
    // préserve juste le ressort ludique du bouton de dé, sans influencer le résultat.
    gameState.lastSkillCheckRoll = { player: skillPlayerId, value: 1 + Math.floor(Math.random() * 20) };
  }

  return finalText;
}

/**
 * Première narration de la partie : pas d'action joueur, juste l'amorce.
 */
async function openingNarration() {
  const playerList = Object.values(gameState.players)
    .map((p) => playerRosterLabel(p))
    .join(", ");
  const userMessage = `[DÉBUT DE PARTIE — les joueurs connectés sont : ${playerList}. Décris le contexte et l'arrivée des héros au point de départ du scénario "${gameState.scenario?.title || ""}" et amorce l'aventure.]`;

  const provider = mjProviders.getProvider(gameState.mjProviderId || "anthropic");
  const { text, usage } = await provider.complete({
    systemBlocks: buildSystemPrompt(),
    messages: [{ role: "user", content: userMessage }],
    maxTokens: MAX_TOKENS,
  });
  logProviderUsage(provider.id, usage);

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  parseTags(text);
  saveState();

  return text;
}

// Libellé d'un joueur dans le message qu'il envoie au MJ. Léger : identique à
// avant l'introduction de dnd5e (non-régression). dnd5e : classe + niveau, la
// forme du joueur n'ayant ni `.character` ni `.emoji`.
function playerActionLabel(player) {
  if (gameState.systemId === "dnd5e") {
    const className = dnd5eSystem.getClasses()[player.classId]?.name || player.classId;
    return `${player.name} (${className} niveau ${player.level})`;
  }
  return `${player.name} (${player.character})`;
}

// Libellé d'un joueur dans la liste des héros présents (narration d'ouverture).
function playerRosterLabel(player) {
  if (gameState.systemId === "dnd5e") {
    const className = dnd5eSystem.getClasses()[player.classId]?.name || player.classId;
    return `${player.name} (${className} niveau ${player.level})`;
  }
  return `${player.name} (${player.character} ${player.emoji})`;
}

/**
 * Résout le tour d'un monstre en combat (dnd5e uniquement) : un seul appel
 * MJ IA pour la narration + la désignation de cible ([CIBLE:...] ou repli sur
 * le joueur vivant au moins de PV), puis le jet d'attaque et les dégâts sont
 * calculés en code (rules-engine) — jamais par le MJ IA. Voir
 * docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.
 * @param {object} participant - gameState.combat.participants[i], kind==="monster"
 * @returns {Promise<string>} narration brute (avec balises) + résumé mécanique déterministe
 */
async function resolveMonsterTurn(participant) {
  await maybeCondenseHistory();

  const userMessage = `[TOUR DE COMBAT — ${participant.name}, PV ${participant.hp}/${participant.hpMax}] C'est le tour de ${participant.name}. Décris son action en 1-3 phrases et désigne sa cible parmi les joueurs vivants avec la balise [CIBLE:id_joueur]. Ne calcule ni jet d'attaque ni dégâts toi-même, le serveur s'en charge.`;

  const provider = mjProviders.getProvider(gameState.mjProviderId || "anthropic");
  const { text, usage } = await provider.complete({
    systemBlocks: buildSystemPrompt(),
    messages: [...gameState.history, { role: "user", content: userMessage }],
    maxTokens: MAX_TOKENS,
  });
  logProviderUsage(provider.id, usage);

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  parseTags(text); // peut positionner gameState.pendingTarget via [CIBLE:...] ou gameState.pendingMonsterAreaSave via [ZONE:...]

  // Effet de zone à jet de sauvegarde (phase 22) : prioritaire sur l'attaque
  // classique ci-dessous — un monstre qui utilise une capacité de zone ce
  // tour-ci ne fait pas aussi une attaque à l'arme le même tour.
  if (gameState.pendingMonsterAreaSave) {
    const areaSave = gameState.pendingMonsterAreaSave;
    gameState.pendingMonsterAreaSave = null;
    saveState();
    return text + resolveMonsterAreaSave(participant, areaSave.targetIds, areaSave);
  }

  const designatedId = gameState.pendingTarget;
  gameState.pendingTarget = null;
  // Cible désignée par le MJ : n'importe quel joueur encore vivant, y compris
  // inconscient à 0 PV (le MJ peut narrativement choisir d'achever un allié
  // à terre). Le repli heuristique ci-dessous reste volontairement plus
  // prudent et ne vise que des joueurs encore conscients (hp > 0), pour ne
  // pas systématiquement acharner l'IA sur un joueur déjà à terre par défaut.
  let target = gameState.combat.participants.find(
    (p) => p.id === designatedId && p.kind === "player" && gameState.players[p.id]?.alive,
  );
  if (!target) {
    target = gameState.combat.participants
      .filter((p) => p.kind === "player" && p.hp > 0)
      .sort((a, b) => a.hp - b.hp)[0];
  }

  saveState();

  if (!target) return text; // plus aucun joueur vivant à cibler

  const monsterData = dnd5eData.get("monsters")[participant.monsterId];
  const action = monsterData?.actions?.[0];
  if (!action) return text;

  // Effets actifs (phase 16) : symétrique de resolvePlayerAttack — un monstre
  // pourrait porter un débuff, un joueur ciblé peut avoir une CA effective
  // différente (ex. +2 Bouclier de la foi) ou accorder l'avantage aux
  // attaquants (ex. paralysé). Aucun sort/capacité monstre n'exploite encore
  // ces mods dans le périmètre audité, mais le mécanisme reste symétrique.
  const bonusDice = attackRollBonusDiceFor(participant.id);
  const disadvantage = hasDisadvantageOnAttackRolls(participant.id);
  const advantage = grantsAdvantageToAttackers(target.id);
  const targetAC = effectiveArmorClass(target);
  const attack = dnd5eRules.resolveAttackRoll({ attackBonus: action.attackBonus, targetAC, bonusDice, advantage, disadvantage });
  const modeLabel = rollModeLabel(attack.rollMode);
  const bonusLabel = attack.bonusRoll ? `+${attack.bonusRoll}` : "";
  let mechanicalSummary;
  if (attack.hit) {
    const damageDice = action.damage?.[0]?.damageDice;
    const damage = damageDice ? dnd5eRules.rollDice(damageDice, { critical: attack.critical }) : 0;
    const critLabel = attack.critical ? " 💥 Coup critique !" : "";
    const result = applyCombatDamage(target.id, damage, { critical: attack.critical });
    if (result?.downedHit) {
      mechanicalSummary = `\n\n🎲 ${participant.name} attaque ${target.name}, déjà inconscient, avec ${action.name}${modeLabel} : ${attack.roll}+${action.attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → touché !${critLabel} Échec automatique d'un jet de sauvegarde contre la mort (${result.failures}/3).${result.dead ? ` 💀 ${target.name} succombe à ses blessures.` : ""}`;
    } else {
      mechanicalSummary = `\n\n🎲 ${participant.name} attaque ${target.name} avec ${action.name}${modeLabel} : ${attack.roll}+${action.attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → touché !${critLabel} ${damage} dégâts (PV restants : ${target.hp}/${target.hpMax}).${concentrationCheckLabel(result)}`;
    }
  } else {
    const fumbleLabel = attack.roll === 1 ? " (échec critique)" : "";
    mechanicalSummary = `\n\n🎲 ${participant.name} attaque ${target.name} avec ${action.name}${modeLabel} : ${attack.roll}+${action.attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → raté${fumbleLabel}.`;
  }

  return text + mechanicalSummary;
}

// Modificateur de caractéristique de lancement de sorts du joueur, résolu
// depuis sa classe (data/classes.json#spellcasting.spellcastingAbility.index,
// ex. "int"/"wis"/"cha" — compatible avec les clés de player.abilityScores).
function spellcastingAbilityModifier(player) {
  const abilityKey = dnd5eSystem.getClasses()[player.classId]?.spellcasting?.spellcastingAbility?.index;
  const score = (player.abilityScores || {})[abilityKey] ?? 10;
  return dnd5eRules.abilityModifier(score);
}

// --- Effets actifs de combat (phase 16) -------------------------------------
// Voir systems/dnd5e/condition-effects.js pour le mapping mécanique complet.
// Petites fonctions d'agrégation réutilisées par resolvePlayerAttack,
// resolvePlayerSpellSave et resolveMonsterTurn — un participant peut porter
// plusieurs effets actifs simultanément (ex. Béni + Entravé).

function activeEffectsOf(participantId) {
  return gameState.combat.participants.find((p) => p.id === participantId)?.activeEffects || [];
}

function attackRollBonusDiceFor(participantId) {
  return activeEffectsOf(participantId)
    .filter((e) => e.mods?.attackRollBonusDice)
    .map((e) => e.mods.attackRollBonusDice);
}

function savingThrowBonusDiceFor(participantId) {
  return activeEffectsOf(participantId)
    .filter((e) => e.mods?.savingThrowBonusDice)
    .map((e) => e.mods.savingThrowBonusDice);
}

function hasDisadvantageOnAttackRolls(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.disadvantageOnAttackRolls);
}

function grantsAdvantageToAttackers(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.advantageForAttackersAgainst);
}

// CA effective d'un participant, en tenant compte des bonus d'effets actifs
// (ex. +2 Bouclier de la foi) — le champ .ac brut reste la valeur de base
// figée au démarrage du combat (startCombat), jamais mutée directement.
function effectiveArmorClass(participant) {
  const bonus = (participant.activeEffects || []).reduce((sum, e) => sum + (e.mods?.acBonus || 0), 0);
  return participant.ac + bonus;
}

// Suffixe court pour la narration mécanique quand un jet a été fait avec
// avantage/désavantage (phase 16).
function rollModeLabel(rollMode) {
  if (rollMode === "advantage") return " (avantage)";
  if (rollMode === "disadvantage") return " (désavantage)";
  return "";
}

// Suffixe de narration pour le jet de sauvegarde de Constitution contre la
// perte de concentration (phase 17), si applyCombatDamage en a déclenché un
// pour ce coup (uniquement quand la cible touchée est un joueur qui concentrait).
function concentrationCheckLabel(result) {
  if (!result?.concentrationCheck) return "";
  const c = result.concentrationCheck;
  const outcome = c.success ? "réussi, concentration maintenue" : "raté, concentration rompue";
  return ` Jet de sauvegarde CON contre la perte de concentration (DD ${c.dc}) : ${c.roll}+${c.modifier}=${c.total} → ${outcome}.`;
}

/**
 * Résout mécaniquement l'attaque d'un joueur contre un monstre en combat,
 * pendant côté joueur de resolveMonsterTurn() : le MJ a déjà désigné la
 * cible via [CIBLE:id_monstre] (voir parseTags), le jet d'attaque et les
 * dégâts sont calculés ici en code, jamais par le MJ IA. Toujours considéré
 * maîtrisé avec son arme (ou ses sorts) — simplification assumée, comme
 * l'ancre de bonus de maîtrise en dur dans rules-engine.js.
 * @param {object} player - gameState.players[id] du joueur dont c'est le tour
 * @param {string} targetId - id du participant monstre désigné par [CIBLE:...]
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort
 * sélectionné pour ce tour (voir askGM) — si son sort a un jet d'attaque
 * (spell.attackType), résout avec les caractéristiques du sort plutôt que
 * l'arme équipée.
 * @param {number | null} smiteSlotLevel - niveau d'emplacement annoncé pour
 * le Châtiment Divin (Paladin, phase 13), ignoré si castSpell est fourni ou
 * si l'attaque rate.
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
// Résout le dé de dégâts d'un sort lancé, cantrip ou sort à emplacement — les
// deux familles scalent sur une clé différente dans data/spells.json : un
// cantrip (spell.level === 0) scale par PALIER DE NIVEAU DE PERSONNAGE
// (damage.damageAtCharacterLevel, clés "1"/"5"/"11"/"17"), un sort à
// emplacement scale par NIVEAU D'EMPLACEMENT dépensé (damage.damageAtSlotLevel).
function damageDiceForCastSpell(castSpell, player) {
  const { spell, slotLevel } = castSpell;
  if (spell.level === 0) {
    const tiers = Object.keys(spell.damage?.damageAtCharacterLevel || {})
      .map(Number)
      .sort((a, b) => a - b);
    if (tiers.length === 0) return null;
    const tier = [...tiers].reverse().find((t) => t <= player.level) ?? tiers[0];
    return spell.damage.damageAtCharacterLevel[String(tier)];
  }
  return (
    spell.damage?.damageAtSlotLevel?.[String(slotLevel)] ||
    spell.damage?.damageAtSlotLevel?.[String(spell.level)] ||
    null
  );
}

function resolvePlayerAttack(player, targetId, castSpell = null, smiteSlotLevel = null, stunningStrike = false) {
  const target = gameState.combat.participants.find(
    (p) => p.id === targetId && p.kind === "monster" && p.hp > 0,
  );
  if (!target) return ""; // cible déjà vaincue ou invalide — pas d'attaque à résoudre

  let attackBonus;
  let attackerLabel;
  let damageDice;
  let addAbilityModToDamage;
  let abilityMod;
  let isFinesse = false;
  let isRanged = false;
  let isHeavyWeapon = false; // arme à deux mains ou polyvalente (Combat en armes lourdes, phase 20)

  if (castSpell && castSpell.spell.attackType) {
    abilityMod = spellcastingAbilityModifier(player);
    attackBonus = abilityMod + dnd5eRules.proficiencyBonus(player.level);
    attackerLabel = castSpell.spell.name;
    damageDice = damageDiceForCastSpell(castSpell, player);
    addAbilityModToDamage = false; // RAW : les dégâts de sort n'ajoutent pas le modificateur d'aptitude
  } else {
    const weapon = getEquippedWeapon(player);
    const abilityScores = player.abilityScores || {};
    const strMod = dnd5eRules.abilityModifier(abilityScores.str ?? 10);
    const dexMod = dnd5eRules.abilityModifier(abilityScores.dex ?? 10);
    isFinesse = weapon?.properties?.some((prop) => prop.index === "finesse");
    isRanged = weapon?.weaponRange === "Ranged";
    isHeavyWeapon = weapon?.properties?.some((prop) => prop.index === "two-handed" || prop.index === "versatile");
    abilityMod = isRanged ? dexMod : isFinesse ? Math.max(strMod, dexMod) : strMod;
    attackBonus = abilityMod + dnd5eRules.proficiencyBonus(player.level);
    // Archerie (style de combat, talent, phase 20) : +2 au jet d'attaque à distance.
    if (isRanged && (player.feats || []).includes("archery")) attackBonus += 2;
    attackerLabel = weapon?.name || "coup à mains nues";
    damageDice = weapon?.damage?.damageDice || "1d1"; // repli mains nues : 1 dégât + modificateur
    addAbilityModToDamage = true;
  }

  // Effets actifs (phase 16) : dés bonus/désavantage propres à l'attaquant,
  // avantage accordé si la cible est ex. paralysée/entravée ou si l'attaquant
  // bénéficie d'un effet consommé à cette attaque (Se cacher...), CA effective
  // de la cible (ex. +2 Bouclier de la foi). Lu AVANT le filtre
  // consumedOnNextAttack ci-dessous (phase 24) : attackRollBonusDiceFor lit le
  // même tableau activeEffects que celui muté par le filtre — un effet
  // combinant attackRollBonusDice + consumedOnNextAttack (Inspiration
  // bardique) verrait sinon son dé retiré avant d'être compté.
  const attackerParticipant = gameState.combat.participants.find((p) => p.id === player.id);
  const bonusDice = attackRollBonusDiceFor(player.id);
  const disadvantage = hasDisadvantageOnAttackRolls(player.id);
  // advantageOnNextAttack (Se cacher) est un mod dédié, distinct de
  // consumedOnNextAttack (phase 24) : un effet consommé à cette attaque
  // n'accorde pas forcément l'avantage (ex. Inspiration bardique, qui ne
  // donne RAW qu'un dé bonus, jamais l'avantage).
  const advantageOnNextAttack = attackerParticipant?.activeEffects?.some((e) => e.mods?.advantageOnNextAttack);
  const advantage = grantsAdvantageToAttackers(target.id) || !!advantageOnNextAttack;
  const targetAC = effectiveArmorClass(target);

  // Se cacher (Action rusée, Voleur, phase 21) et autres effets à
  // consommation immédiate (Inspiration bardique, phase 24) : retirés dès
  // cette attaque, qu'elle touche ou rate — RAW, attaquer révèle toujours un
  // Voleur caché, et l'Inspiration bardique se consomme sur la tentative.
  if (attackerParticipant?.activeEffects?.some((e) => e.mods?.consumedOnNextAttack)) {
    attackerParticipant.activeEffects = attackerParticipant.activeEffects.filter((e) => !e.mods?.consumedOnNextAttack);
  }

  const attack = dnd5eRules.resolveAttackRoll({ attackBonus, targetAC, bonusDice, advantage, disadvantage });
  const modeLabel = rollModeLabel(attack.rollMode);
  const bonusLabel = attack.bonusRoll ? `+${attack.bonusRoll}` : "";
  if (!attack.hit) {
    const fumbleLabel = attack.roll === 1 ? " (échec critique)" : "";
    return `\n\n🎲 ${player.name} attaque ${target.name} avec ${attackerLabel}${modeLabel} : ${attack.roll}+${attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → raté${fumbleLabel}.`;
  }
  const critLabel = attack.critical ? " 💥 Coup critique !" : "";

  // Combat en armes lourdes (style de combat, talent, phase 20) : relance UNE
  // fois chaque dé de dégâts sous 3 (1 ou 2), garde le second jet même s'il
  // est pire — uniquement à l'arme (jamais un sort), arme à deux mains ou
  // polyvalente équipée.
  const hasGreatWeaponFighting = !castSpell && isHeavyWeapon && (player.feats || []).includes("great-weapon-fighting");
  const rollWeaponDamage = () =>
    dnd5eRules.rollDice(damageDice, { critical: attack.critical, rerollBelow: hasGreatWeaponFighting ? 3 : 0 });

  let rolled = damageDice ? rollWeaponDamage() : 0;

  // Combat robuste / Savage Attacker (talent, phase 20) : relance l'intégralité
  // des dés de dégâts une fois par tour, garde le meilleur des deux totaux —
  // avant ajout du modificateur d'aptitude (RAW), uniquement à l'arme.
  let savageAttackerUsed = false;
  if (!castSpell && damageDice && (player.feats || []).includes("savage-attacker") && !gameState.combat.savageAttackerUsedThisTour) {
    rolled = Math.max(rolled, rollWeaponDamage());
    gameState.combat.savageAttackerUsedThisTour = true;
    savageAttackerUsed = true;
  }

  // Attaque sournoise (Voleur, phase 12) : bonus conditionnel une fois par
  // tour sur une attaque à l'arme (jamais un sort), arme de finesse ou à
  // distance équipée — option B actée (pas de vérification d'avantage/allié
  // adjacent, notions absentes du moteur actuel).
  let sneakAttackDice = null;
  let sneakAttackDamage = 0;
  if (!castSpell && player.classId === "rogue" && (isFinesse || isRanged) && !gameState.combat.sneakAttackUsedThisTurn) {
    const { diceCount, diceValue } = dnd5eSystem.resources.levelEntry("rogue", player.level).classSpecific.sneakAttack;
    sneakAttackDice = `${diceCount}d${diceValue}`;
    sneakAttackDamage = dnd5eRules.rollDice(sneakAttackDice, { critical: attack.critical });
    gameState.combat.sneakAttackUsedThisTurn = true;
  }

  // Châtiment Divin (Paladin, phase 13) : dépense volontaire d'un emplacement
  // de sort, décomptée seulement maintenant que le coup est confirmé touché —
  // annoncer smiteSlotLevel sur une attaque ratée ne consomme jamais
  // l'emplacement. Jamais sur un sort (déjà rejeté en amont dans server.js,
  // le `!castSpell` ici est une sécurité redondante).
  let smiteDice = null;
  let smiteDamage = 0;
  if (!castSpell && smiteSlotLevel) {
    const smiteSlot = player.resources?.[`spellSlot${smiteSlotLevel}`];
    if (smiteSlot && smiteSlot.current > 0) {
      smiteSlot.current -= 1;
      const monster = dnd5eData.get("monsters")[target.monsterId];
      let diceCount = Math.min(5, 1 + smiteSlotLevel);
      if (monster?.type === "undead" || monster?.type === "fiend") diceCount += 1;
      smiteDice = `${diceCount}d8`;
      smiteDamage = dnd5eRules.rollDice(smiteDice, { critical: attack.critical });
    }
  }

  // Rafale occulte amplifiée (Agonizing Blast, Occultiste, phase 19) : ajoute
  // le modificateur de Charisme aux dégâts d'Eldritch Blast — exception
  // nommée (RAW, les dégâts de sort n'ajoutent normalement pas le
  // modificateur d'aptitude), pas une règle générale à étendre à d'autres
  // sorts/invocations.
  let agonizingBlastBonus = 0;
  if (castSpell?.spell.index === "eldritch-blast" && (player.invocations || []).includes("agonizing-blast")) {
    agonizingBlastBonus = dnd5eRules.abilityModifier(player.abilityScores?.cha ?? 10);
  }

  // Rage (Barbare, phase 24) : bonus de dégâts fixe (pas un dé), posé par
  // resolveRageBonusAction dans l'effet actif "raging". Simplification
  // assumée : appliqué à toute attaque de mêlée à l'arme, sans distinguer
  // quelle aptitude (Force/Dextérité) a servi pour une arme de finesse — le
  // moteur n'expose pas cette distinction (abilityMod prend déjà le meilleur
  // des deux), même niveau de granularité que l'Attaque sournoise "option B".
  // Résistance aux dégâts B/P/S encaissés (volet défensif de Rage) :
  // volontairement différée, voir docs/adr/systemes_jeu_multiples/24-phase-24-rage-frappe-etourdissante-inspiration-bardique.md.
  let rageDamage = 0;
  if (!castSpell && !isRanged) {
    const ragingEffect = attackerParticipant?.activeEffects?.find((e) => e.id === "raging");
    if (ragingEffect) rageDamage = ragingEffect.mods.damageBonus;
  }

  const damage = Math.max(
    1,
    rolled + (addAbilityModToDamage ? abilityMod : 0) + sneakAttackDamage + smiteDamage + agonizingBlastBonus + rageDamage,
  );
  applyCombatDamage(target.id, damage);
  const defeated = target.hp <= 0 ? " 💀 vaincu !" : "";
  const sneakLabel = sneakAttackDice ? ` (dont ${sneakAttackDamage} sournois, ${sneakAttackDice})` : "";
  const smiteLabel = smiteDice ? ` (dont ${smiteDamage} châtiment divin, ${smiteDice})` : "";
  const agonizingLabel = agonizingBlastBonus ? ` (dont ${agonizingBlastBonus} rafale occulte amplifiée)` : "";
  const savageLabel = savageAttackerUsed ? " (dégâts relancés — Combat robuste)" : "";
  const rageLabel = rageDamage ? ` (dont ${rageDamage} rage)` : "";

  // Frappe étourdissante (Moine, phase 24) : consomme 1 point de Ki sur un
  // coup confirmé touché, indépendamment du résultat du jet de sauvegarde
  // (RAW — la tentative coûte le point, réussie ou non). roundsRemaining: 2,
  // pas 1 : "jusqu'à la fin du PROCHAIN tour du monstre" compte tenu du point
  // de décompte (décrémenté au début du propre tour du monstre, voir
  // decrementActiveEffects) — ne pas "corriger" vers 1 sans relire ce
  // commentaire, ce n'est pas une erreur de calcul.
  let stunLabel = "";
  if (!castSpell && stunningStrike) {
    const kiPool = player.resources?.ki;
    if (kiPool && kiPool.current > 0) {
      kiPool.current -= 1;
      const monster = dnd5eData.get("monsters")[target.monsterId];
      const dc = 8 + dnd5eRules.proficiencyBonus(player.level) + dnd5eRules.abilityModifier(player.abilityScores?.wis ?? 10);
      const savingThrowProf = monster?.proficiencies?.find((p) => p.proficiency?.index === "saving-throw-con");
      const modifier = savingThrowProf ? savingThrowProf.value : dnd5eRules.abilityModifier(monster?.constitution ?? 10);
      const save = dnd5eRules.resolveSavingThrow({ modifier, dc });
      if (!save.success) {
        target.activeEffects = target.activeEffects || [];
        target.activeEffects.push({
          id: "stunned",
          label: "Étourdi",
          source: player.id,
          roundsRemaining: 2,
          mods: { preventsAction: true, advantageForAttackersAgainst: true },
        });
      }
      stunLabel = ` — Frappe étourdissante : jet de sauvegarde CON (DD ${dc}) ${save.roll}+${modifier}=${save.total} → ${save.success ? "réussi" : "raté, étourdi !"}`;
    }
  }

  return `\n\n🎲 ${player.name} attaque ${target.name} avec ${attackerLabel}${modeLabel} : ${attack.roll}+${attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → touché !${critLabel} ${damage} dégâts${sneakLabel}${smiteLabel}${agonizingLabel}${savageLabel}${rageLabel} (PV restants : ${target.hp}/${target.hpMax}).${defeated}${stunLabel}`;
}

/**
 * Résout mécaniquement un sort à jet de sauvegarde lancé par un joueur en
 * combat, potentiellement contre plusieurs cibles (zone d'effet) désignées
 * par le MJ via [CIBLES:...] (voir parseTags). Chaque cible fait son propre
 * jet de sauvegarde contre la DD du lanceur ; dégâts pleins en cas d'échec,
 * selon spell.dc.dcSuccess en cas de réussite ("half" = moitié arrondie au
 * plus bas, "none"/"other" = aucun dégât mécanique, effet narratif seulement).
 * Un jet de sauvegarde ne "critique" jamais pour les dégâts (RAW), seuls les
 * jets d'attaque doublent les dégâts — voir resolvePlayerAttack.
 * @param {object} player - gameState.players[id] du joueur dont c'est le tour
 * @param {string[]} targetIds - ids des participants monstres désignés par [CIBLES:...]
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort sélectionné pour ce tour
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolvePlayerSpellSave(player, targetIds, castSpell) {
  if (!castSpell || !castSpell.spell.dc) return ""; // pas de sort à sauvegarde valide en contexte — rien à résoudre

  const { spell } = castSpell;
  const dc = 8 + dnd5eRules.proficiencyBonus(player.level) + spellcastingAbilityModifier(player);
  const dcAbility = spell.dc.dcType?.index; // ex. "dex"
  const dcSuccess = spell.dc.dcSuccess; // "half" | "none" | "other"
  const damageDice = damageDiceForCastSpell(castSpell, player);
  const abilityFullName = { str: "strength", dex: "dexterity", con: "constitution", int: "intelligence", wis: "wisdom", cha: "charisma" }[dcAbility];

  const lines = [];
  for (const targetId of targetIds) {
    const target = gameState.combat.participants.find((p) => p.id === targetId && p.kind === "monster" && p.hp > 0);
    if (!target) continue; // cible déjà vaincue ou invalide

    const monster = dnd5eData.get("monsters")[target.monsterId];
    const savingThrowProf = monster?.proficiencies?.find((p) => p.proficiency?.index === `saving-throw-${dcAbility}`);
    const modifier = savingThrowProf ? savingThrowProf.value : dnd5eRules.abilityModifier(monster?.[abilityFullName] ?? 10);

    // Effets actifs (phase 16) : dés bonus au jet de sauvegarde propres à la
    // cible (ex. +1d4 Béni) — aucune notion d'avantage/désavantage aux jets
    // de sauvegarde n'est modélisée dans ce périmètre (voir l'ADR).
    const bonusDice = savingThrowBonusDiceFor(target.id);
    const save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice });
    const bonusLabel = save.bonusRoll ? `+${save.bonusRoll}` : "";
    const fullDamage = damageDice ? dnd5eRules.rollDice(damageDice) : 0;
    const damage = save.success ? (dcSuccess === "half" ? Math.floor(fullDamage / 2) : 0) : fullDamage;

    if (damage > 0) applyCombatDamage(target.id, damage);
    const defeated = target.hp <= 0 ? " 💀 vaincu !" : "";
    const outcome = save.success ? "réussi" : "raté";
    lines.push(
      `🎲 ${target.name} — jet de sauvegarde ${(dcAbility || "?").toUpperCase()} contre ${spell.name} (DD ${dc}) : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} ! ${damage} dégâts (PV restants : ${target.hp}/${target.hpMax}).${defeated}`,
    );
  }

  if (lines.length === 0) return "";
  return `\n\n${lines.join("\n")}`;
}

/**
 * Résout un effet de zone à jet de sauvegarde d'un monstre/piège contre des
 * joueurs (phase 22, complète l'Esquive totale du Voleur) — symétrique de
 * resolvePlayerSpellSave mais dans l'autre sens (monstre → joueurs). Chaque
 * joueur désigné par [ZONE:...] (voir parseTags) fait son propre jet de
 * sauvegarde contre dc : dégâts pleins en cas d'échec, moitié arrondie au
 * plus bas en cas de réussite — sauf pour un Voleur niveau 7+ (Esquive
 * totale), qui prend le résultat inverse (aucun dégât si réussite, moitié
 * seulement si échec).
 * @param {object} monsterParticipant - participant de combat à l'origine de l'effet
 * @param {string[]} targetIds - ids des joueurs désignés par [ZONE:...]
 * @param {{dc: number, ability: string, damageDice: string}} params
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveMonsterAreaSave(monsterParticipant, targetIds, { dc, ability, damageDice }) {
  const lines = [];
  for (const targetId of targetIds) {
    const participant = gameState.combat.participants.find((p) => p.id === targetId && p.kind === "player");
    const player = gameState.players[targetId];
    if (!participant || !player || !player.alive) continue; // cible invalide ou morte

    const abilityScore = player.abilityScores?.[ability] ?? 10;
    const abilityMod = dnd5eRules.abilityModifier(abilityScore);
    const classInfo = dnd5eData.get("classes")[player.classId];
    const isProficient = classInfo?.savingThrows?.some((s) => s.index === ability);
    const modifier = abilityMod + (isProficient ? dnd5eRules.proficiencyBonus(player.level) : 0);
    const bonusDice = savingThrowBonusDiceFor(participant.id);

    const save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice });
    const bonusLabel = save.bonusRoll ? `+${save.bonusRoll}` : "";
    const fullDamage = damageDice ? dnd5eRules.rollDice(damageDice) : 0;

    // Esquive totale (Voleur niveau 7+, phase 22) : grille de résultat
    // inversée par rapport au comportement par défaut — deux branches
    // explicites plutôt qu'un multiplicateur générique, pour rester lisible.
    const hasEvasion = player.classId === "rogue" && player.level >= 7;
    const damage = hasEvasion
      ? save.success
        ? 0
        : Math.floor(fullDamage / 2)
      : save.success
        ? Math.floor(fullDamage / 2)
        : fullDamage;

    const result = damage > 0 ? applyCombatDamage(targetId, damage) : null;
    const outcome = save.success ? "réussi" : "raté";
    const evasionLabel = hasEvasion ? " (Esquive totale)" : "";
    const abilityLabel = ability.toUpperCase();

    if (result?.downedHit) {
      lines.push(
        `🎲 ${player.name}, déjà inconscient — jet de sauvegarde ${abilityLabel} contre ${monsterParticipant.name} (DD ${dc}) : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} !${evasionLabel} Échec automatique d'un jet de sauvegarde contre la mort (${result.failures}/3).${result.dead ? ` 💀 ${player.name} succombe à ses blessures.` : ""}`,
      );
      continue;
    }

    const defeated = participant.hp <= 0 ? " 💀 vaincu !" : "";
    lines.push(
      `🎲 ${player.name} — jet de sauvegarde ${abilityLabel} contre ${monsterParticipant.name} (DD ${dc}) : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} ! ${damage} dégâts${evasionLabel} (PV restants : ${participant.hp}/${participant.hpMax}).${concentrationCheckLabel(result)}${defeated}`,
    );
  }

  if (lines.length === 0) return "";
  return `\n\n${lines.join("\n")}`;
}

// Résout un montant de soin depuis le format brut de data/spells.json
// (healAtSlotLevel) : soit un dé avec un suffixe "+ MOD" littéral à substituer
// par le modificateur d'aptitude réel du lanceur (ex. Cure Wounds : "1d8 + MOD"),
// soit une valeur fixe sans dé (ex. Aid : "5") — rollDice() n'accepte que le
// format "NdF[+/-N]", donc on ne l'appelle que si un dé est réellement présent.
function resolveHealAmount(raw, abilityMod) {
  const modToken = abilityMod >= 0 ? `+${abilityMod}` : `${abilityMod}`;
  const normalized = raw.replace(/\+\s*MOD\b/i, modToken).replace(/\s+/g, "");
  if (/^\d+$/.test(normalized)) return parseInt(normalized, 10);
  return dnd5eRules.rollDice(normalized);
}

/**
 * Résout mécaniquement un sort de soin lancé par un joueur en combat,
 * potentiellement sur plusieurs alliés (Mass Cure Wounds, Prayer of Healing)
 * désignés par le MJ via [CIBLES SOIN:...] (voir parseTags). Jet de soin réel
 * par cible (pas une moyenne fixe), appliqué via applyHeal (game-state.js,
 * phase 14 : plafond PV max, levée d'agonie/stabilisation, sync combat).
 * @param {object} player - gameState.players[id] du joueur dont c'est le tour
 * @param {string[]} targetIds - ids des alliés désignés par [CIBLES SOIN:...]
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort sélectionné pour ce tour
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolvePlayerSpellHeal(player, targetIds, castSpell) {
  if (!castSpell || !castSpell.spell.healAtSlotLevel) return ""; // pas un sort de soin en contexte — rien à résoudre

  const { spell, slotLevel } = castSpell;
  const raw = spell.healAtSlotLevel[String(slotLevel)] || spell.healAtSlotLevel[String(spell.level)];
  if (!raw) return "";
  const abilityMod = spellcastingAbilityModifier(player);

  const lines = [];
  for (const targetId of targetIds) {
    const target = gameState.players[targetId];
    if (!target || !target.alive) continue; // cible invalide ou morte — pas de soin possible

    const amount = resolveHealAmount(raw, abilityMod);
    applyHeal(target, amount);
    lines.push(`💚 ${spell.name} soigne ${target.name} : ${amount} PV (PV actuels : ${target.hp}/${target.maxHp}).`);
  }

  if (lines.length === 0) return "";
  return `\n\n${lines.join("\n")}`;
}

/**
 * Résout l'effet de Renvoi des morts-vivants du Conduit Divin (Clerc, complète
 * la phase 14) : chaque mort-vivant vivant du combat fait un jet de
 * sauvegarde de Sagesse contre 8 + bonus de maîtrise + modificateur de
 * Sagesse du Clerc ; en cas d'échec, effrayé (+ doit fuir, narratif) pour 10
 * rounds. Résolu en code, jamais par le MJ — symétrique de
 * resolvePlayerSpellSave. Ne fait rien (chaîne vide) hors combat ou si aucun
 * mort-vivant n'est présent.
 * @param {object} player - gameState.players[id] du Clerc qui invoque
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveTurnUndead(player) {
  if (!gameState.combat.active) return "";
  const monsters = dnd5eData.get("monsters");
  const undeadParticipants = gameState.combat.participants.filter(
    (p) => p.kind === "monster" && p.hp > 0 && monsters[p.monsterId]?.type === "undead",
  );
  if (undeadParticipants.length === 0) return "";

  const wisMod = dnd5eRules.abilityModifier(player.abilityScores?.wis ?? 10);
  const dc = 8 + dnd5eRules.proficiencyBonus(player.level) + wisMod;

  const lines = [];
  for (const target of undeadParticipants) {
    const monster = monsters[target.monsterId];
    const savingThrowProf = monster?.proficiencies?.find((p) => p.proficiency?.index === "saving-throw-wis");
    const modifier = savingThrowProf ? savingThrowProf.value : dnd5eRules.abilityModifier(monster?.wisdom ?? 10);
    const bonusDice = savingThrowBonusDiceFor(target.id);
    const save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice });
    const bonusLabel = save.bonusRoll ? `+${save.bonusRoll}` : "";
    const outcome = save.success ? "réussi" : "raté";

    if (!save.success) {
      target.activeEffects = target.activeEffects || [];
      target.activeEffects.push({
        id: "frightened",
        label: "Effrayé",
        source: player.id,
        roundsRemaining: 10,
        mods: { disadvantageOnAttackRolls: true, mustFlee: true },
      });
    }

    lines.push(
      `🎲 ${target.name} — jet de sauvegarde SAG contre le Renvoi des morts-vivants (DD ${dc}) : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} !${save.success ? "" : " Effrayé, cherche à fuir (10 rounds)."}`,
    );
  }

  return `\n\n${lines.join("\n")}`;
}

/**
 * Résout l'Action rusée — Se cacher (Voleur, phase 21, fondation économie
 * d'action bonus) : jet de Discrétion (1d20 + modificateur de DEX + bonus de
 * maîtrise, le Voleur étant toujours maîtrisé en Discrétion RAW) contre la
 * Perception passive la plus élevée parmi les monstres vivants du combat
 * (simplification assumée, pas de jet de Perception actif par monstre).
 * Succès → effet `hidden` posé sur le participant du joueur, consommé au
 * prochain jet d'attaque (voir resolvePlayerAttack), pas décompté par round.
 * Échec → aucun effet, mais l'emplacement d'action bonus reste consommé
 * (décompté par l'appelant, server.js#POST /action).
 * @param {object} player - gameState.players[id] du joueur qui tente de se cacher
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveHideBonusAction(player) {
  const monsters = gameState.combat.participants.filter((p) => p.kind === "monster" && p.hp > 0);
  const monsterCatalog = dnd5eData.get("monsters");
  const dc =
    monsters.length > 0
      ? Math.max(...monsters.map((p) => monsterCatalog[p.monsterId]?.senses?.passivePerception ?? 10))
      : 10;

  const dexMod = dnd5eRules.abilityModifier(player.abilityScores?.dex ?? 10);
  const modifier = dexMod + dnd5eRules.proficiencyBonus(player.level);
  // resolveSavingThrow résout n'importe quel jet d20+modificateur vs DC
  // (nat 20/1 auto réussite/échec) — mécaniquement identique à un test de
  // compétence, réutilisée telle quelle plutôt que dupliquer la logique.
  const check = dnd5eRules.resolveSavingThrow({ modifier, dc });

  if (!check.success) {
    return `\n\n🎲 ${player.name} tente de se cacher (Discrétion) : ${check.roll}+${modifier}=${check.total} vs Perception passive ${dc} → raté, reste visible.`;
  }

  const participant = gameState.combat.participants.find((p) => p.id === player.id);
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "hidden",
      label: "Caché",
      source: player.id,
      roundsRemaining: null, // consommé à l'usage (consumedOnNextAttack), pas par round
      // advantageOnNextAttack (phase 24) : mod dédié à l'avantage, distinct de
      // consumedOnNextAttack — Se cacher accorde RAW l'avantage, contrairement
      // à d'autres effets à consommation immédiate (Inspiration bardique).
      mods: { consumedOnNextAttack: true, advantageOnNextAttack: true },
    });
  }
  return `\n\n🎲 ${player.name} tente de se cacher (Discrétion) : ${check.roll}+${modifier}=${check.total} vs Perception passive ${dc} → réussi ! Caché jusqu'à sa prochaine attaque.`;
}

/**
 * Résout l'activation de la Rage (Barbare, phase 24) : décompte fait par
 * l'appelant (server.js#POST /action), cette fonction pose seulement l'effet
 * actif "raging" (bonus de dégâts fixe, voir gm.js#resolvePlayerAttack — la
 * résistance aux dégâts encaissés est volontairement différée, voir l'ADR).
 * @param {object} player - gameState.players[id] du Barbare qui entre en rage
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveRageBonusAction(player) {
  const { rageDamageBonus } = dnd5eSystem.resources.levelEntry("barbarian", player.level).classSpecific;
  const participant = gameState.combat.participants.find((p) => p.id === player.id);
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "raging",
      label: "En rage",
      source: player.id,
      roundsRemaining: 10, // 1 minute RAW
      mods: { damageBonus: rageDamageBonus },
    });
  }
  return `\n\n🔥 ${player.name} entre en rage (+${rageDamageBonus} aux dégâts de mêlée, 10 rounds).`;
}

/**
 * Résout l'Inspiration bardique (Barde, phase 24) : décompte fait par
 * l'appelant, pose l'effet sur le participant CIBLE (pas le Barde) — un dé
 * bonus consommé sur son prochain jet d'attaque uniquement (écart RAW
 * assumé : pas de jet de compétence/sauvegarde, voir l'ADR).
 * @param {object} player - gameState.players[id] du Barde
 * @param {object} target - gameState.players[id] du bénéficiaire
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveBardicInspirationBonusAction(player, target) {
  const { bardicInspirationDie } = dnd5eSystem.resources.levelEntry("bard", player.level).classSpecific;
  const die = `1d${bardicInspirationDie}`;
  const participant = gameState.combat.participants.find((p) => p.id === target.id);
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "bardic-inspiration",
      label: "Inspiration bardique",
      source: player.id,
      roundsRemaining: null, // consommé à l'usage (consumedOnNextAttack), pas par round
      mods: { attackRollBonusDice: die, consumedOnNextAttack: true },
    });
  }
  return `\n\n🎵 ${player.name} inspire ${target.name} (Inspiration bardique, ${die} sur son prochain jet d'attaque).`;
}

/**
 * Résout un test de compétence désigné par le MJ via la balise
 * [JET DE COMPÉTENCE — Nom : skill-index DD N] (phase 5, moteur de jets de
 * compétence — voir docs/adr/creations-et-niveaux/05-phase-5-moteur-jets-competence.md).
 * Le MJ ne voit jamais le d20 brut : narre l'intention sans connaître le
 * résultat, pose la balise, puis ce résumé mécanique est concaténé à sa
 * narration en un seul appel (même principe que resolveHideBonusAction).
 * @param {object} player - gameState.players[id] du joueur désigné
 * @param {string} skillId - index SRD de la compétence (skills.json)
 * @param {number} dc - DD choisi par le MJ selon le contexte narratif
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveGenericSkillCheck(player, skillId, dc) {
  const skill = dnd5eData.get("skills")[skillId];
  if (!player || !skill) {
    return `\n\n🎲 (compétence "${skillId}" non reconnue, jet ignoré)`;
  }
  const check = dnd5eRules.resolveSkillCheck(player, skillId, dc);
  const outcome = check.success ? "réussi" : "raté";
  return `\n\n🎲 ${player.name} — test de ${skill.name} (DD ${dc}) : ${check.roll}+${check.modifier}=${check.total} → ${outcome} !`;
}

// --- Parsing des balises ---------------------------------------------------

function parseTags(text, castSpell = null) {
  // [PV:player_id:25] — l'ID correspond à la clé dans gameState.players.
  // Léger : comportement inchangé caractère pour caractère (0 PV = mort).
  // dnd5e EN COMBAT STRUCTURÉ : 0 PV rend inconscient et déclenche le jet de
  // sauvegarde contre la mort (voir enterDyingState) plutôt que de tuer
  // directement — le tour du joueur (voir advanceTurn/promptDeathSaveIfNeeded
  // dans server.js) est ce qui déclenche chaque jet, donc ce mécanisme exige
  // un combat actif. Hors combat structuré (narration libre : piège, chute…),
  // rien n'appelle jamais ce joueur à rejouer un jet de sauvegarde — on garde
  // donc l'ancien comportement simple (0 PV = mort) pour ne pas le bloquer
  // indéfiniment hors de /action sans jamais lui proposer de jet. Toute
  // remontée au-dessus de 0 efface un état d'agonie/stabilisation hérité d'un
  // combat précédent, dans les deux cas.
  const pvMatches = text.matchAll(/\[PV:([-\w]+):(\d+)\]/g);
  for (const match of pvMatches) {
    const [, playerId, hp] = match;
    const player = gameState.players[playerId];
    if (!player) continue;
    const newHp = Math.max(0, parseInt(hp, 10));
    player.hp = newHp;
    if (gameState.systemId === "dnd5e") {
      if (newHp === 0) {
        if (gameState.combat.active) {
          if (player.alive && !player.dying && !player.stable) enterDyingState(player);
        } else if (player.alive) {
          player.alive = false;
        }
      } else {
        clearDeathSaveState(player);
      }
      syncCombatParticipantHp(playerId, newHp);
    } else if (newHp === 0) {
      player.alive = false;
    }
  }

  // Demande de jet : [JET D20 REQUIS — NomJoueur] — on cherche le joueur par son nom.
  const rollMatch = text.match(/\[JET\s+D20\s+REQUIS\s*[—\-]\s*([^\]]+)\]/i);
  if (rollMatch) {
    const nameLower = rollMatch[1].trim().toLowerCase();
    for (const [id, p] of Object.entries(gameState.players)) {
      if (p.name.toLowerCase() === nameLower) {
        gameState.pendingRollFor = { player: id };
        break;
      }
    }
  }

  // Butin accordé par le MJ : [OBJET:id_joueur:id_objet:quantite]
  // Le MJ utilise parfois le nom affiché du joueur (ex: "Grondin") au lieu de
  // son identifiant technique (ex: "grondin") malgré la consigne du prompt
  // système — on retombe donc sur une recherche par nom, comme pour le jet de dé.
  const itemMatches = text.matchAll(/\[OBJET:([-\w]+):([-\w]+):(\d+)\]/g);
  for (const match of itemMatches) {
    const [, rawPlayerId, itemId, qtyStr] = match;
    const player = resolvePlayer(rawPlayerId);
    const catalogItem = ITEMS[itemId];
    if (!player || !catalogItem) continue; // id inconnu — balise ignorée silencieusement
    const quantity = Math.max(1, parseInt(qtyStr, 10) || 1);
    grantItem(player, catalogItem, quantity);
  }

  // Combat (dnd5e uniquement) — voir docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.
  if (gameState.systemId === "dnd5e") {
    // Début : [COMBAT DEBUT:id_monstre:quantite,id_monstre2:quantite2]
    const combatStartMatch = text.match(/\[COMBAT\s+DEBUT:([^\]]+)\]/i);
    if (combatStartMatch && !gameState.combat.active) {
      startCombat(combatStartMatch[1]);
    }

    // Désignation de cible : [CIBLE:...] (une seule cible : arme ou sort à
    // jet d'attaque) ou [CIBLES:id1,id2,...] (plusieurs cibles : sort à jet
    // de sauvegarde en zone). Pendant un tour de monstre, [CIBLE:...] désigne
    // un joueur (resolvePlayer, comme avant). Pendant le tour d'un joueur qui
    // attaque, la résolution mécanique (jet d'attaque/sauvegarde + dégâts)
    // est faite juste après dans askGM(), voir resolvePlayerAttack() et
    // resolvePlayerSpellSave().
    const active = getActiveCombatParticipant();
    const targetsMatch = text.match(/\[CIBLES:([^\]]+)\]/i);
    if (targetsMatch && active?.kind === "player") {
      const ids = targetsMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((rawId) => resolveMonsterParticipant(rawId))
        .filter(Boolean)
        .map((p) => p.id);
      if (ids.length > 0) gameState.pendingPlayerSpellTargets = ids;
    } else {
      const targetMatch = text.match(/\[CIBLE:([-\w]+)\]/i);
      if (targetMatch && gameState.combat.active) {
        if (active?.kind === "monster") {
          const target = resolvePlayer(targetMatch[1]);
          if (target) gameState.pendingTarget = target.id;
        } else if (active?.kind === "player") {
          const target = resolveMonsterParticipant(targetMatch[1]);
          if (target) gameState.pendingPlayerAttack = { targetId: target.id };
        }
      }
    }

    // Désignation de cible(s) de soin : [CIBLES SOIN:id1,id2,...] — symétrique
    // de [CIBLES:...] mais pour des alliés (sort de soin, phase 15). Résolu
    // via resolvePlayer (id technique ou nom affiché), comme [CIBLE:...] côté
    // monstre.
    const healTargetsMatch = text.match(/\[CIBLES\s+SOIN:([^\]]+)\]/i);
    if (healTargetsMatch && active?.kind === "player") {
      const healIds = healTargetsMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((rawId) => resolvePlayer(rawId))
        .filter(Boolean)
        .map((p) => p.id);
      if (healIds.length > 0) gameState.pendingPlayerHealTargets = healIds;
    }

    // Test de compétence mécanisé (phase 5, moteur de jets de compétence) :
    // [JET DE COMPÉTENCE — Nom : skill-index DD N] — remplace [JET D20
    // REQUIS] pour tout jet associé à une des 18 compétences SRD. Résolu par
    // le serveur en un seul appel (voir askGM ci-dessus), jamais par un
    // second aller-retour via /roll comme l'ancienne balise générique.
    const skillCheckMatch = text.match(
      /\[JET\s+DE\s+COMP[ÉE]TENCE\s*[—\-]\s*([^:]+):\s*([a-z-]+)\s+DD\s*(\d+)\]/i,
    );
    if (skillCheckMatch) {
      const [, rawName, skillId, dcStr] = skillCheckMatch;
      const nameLower = rawName.trim().toLowerCase();
      for (const [id, p] of Object.entries(gameState.players)) {
        if (p.name.toLowerCase() === nameLower) {
          gameState.pendingSkillCheck = { player: id, skillId: skillId.toLowerCase(), dc: parseInt(dcStr, 10) };
          break;
        }
      }
    }

    // Effet de zone à jet de sauvegarde d'un monstre (phase 22, complète
    // l'Esquive totale du Voleur) : [ZONE:dd:caractéristique:dégâts:id1,id2,...]
    // (ex. [ZONE:13:dex:4d6:grondin,sylvain]) — symétrique de [CIBLES:...]
    // mais dans l'autre sens (monstre → joueurs). Résolu en fin de
    // resolveMonsterTurn, jamais par le MJ (voir resolveMonsterAreaSave).
    const zoneMatch = text.match(/\[ZONE:(\d+):(\w+):(\d+d\d+(?:[+-]\d+)?):([^\]]+)\]/i);
    if (zoneMatch && active?.kind === "monster") {
      const [, dcStr, rawAbility, damageDice, idsRaw] = zoneMatch;
      const ability = normalizeAbility(rawAbility);
      if (!ability) {
        // R2 (docs/plans/integration-mj-local-ollama.md) : le regex ci-dessus
        // n'impose aucune contrainte sur ce champ (\w+ accepte n'importe quel
        // mot) — un modèle local moins strict que Claude peut renvoyer le mot
        // complet ou une variante plutôt que l'abréviation SRD attendue.
        // Ignorer la balise plutôt que de résoudre avec un modificateur
        // silencieusement faux (repli `?? 10` dans resolveMonsterAreaSave).
        console.warn(`[ZONE] caractéristique non reconnue dans la balise MJ : "${rawAbility}" — balise ignorée`);
      } else {
        const zoneTargetIds = idsRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((rawId) => resolvePlayer(rawId))
          .filter(Boolean)
          .map((p) => p.id);
        if (zoneTargetIds.length > 0) {
          gameState.pendingMonsterAreaSave = {
            dc: parseInt(dcStr, 10),
            ability,
            damageDice,
            targetIds: zoneTargetIds,
          };
        }
      }
    }

    // États/conditions/buffs de combat (phase 16) : [ETAT:cible:id_effet:duree_rounds]
    // applique un effet (ex. [ETAT:gobelin-1:frightened:1], [ETAT:sylvain:bless:10]) ;
    // [ETAT FIN:cible:id_effet] le retire avant expiration naturelle. id_effet
    // résolu dans systems/dnd5e/condition-effects.js — un id d'effet ou de
    // cible inconnu est ignoré silencieusement, même tolérance que
    // [OBJET:...]/[PV:...]. Voir docs/adr/systemes_jeu_multiples/16-*.md.

    // Concentration (phase 17) : si le sort en cours de résolution est à
    // concentration, rompre toute concentration précédente du lanceur AVANT
    // de poser le nouvel effet (RAW : jamais deux sorts de concentration à la
    // fois), puis démarrer le suivi de la nouvelle concentration — une seule
    // fois pour tout ce tour, même si le sort touche plusieurs cibles (ex.
    // Bless sur 2 alliés = 2 effectRefs sous la même concentration).
    let concentrationCaster = null;
    if (castSpell?.spell.concentration && active?.kind === "player") {
      concentrationCaster = gameState.players[active.id];
      if (concentrationCaster) {
        if (concentrationCaster.concentration) breakConcentration(concentrationCaster);
        concentrationCaster.concentration = {
          spellId: castSpell.spell.index,
          spellName: castSpell.spell.name,
          effectRefs: [],
        };
      }
    }

    const applyEffectMatches = text.matchAll(/\[ETAT:([^:\]]+):([-\w]+):(\d+)\]/gi);
    for (const match of applyEffectMatches) {
      const [, rawTargetId, effectId, roundsStr] = match;
      const definition = dnd5eSystem.conditionEffects.effectDefinition(effectId.toLowerCase());
      const effectTarget = resolveCombatParticipant(rawTargetId.trim());
      if (!definition || !effectTarget) continue;
      const newEffect = {
        id: effectId.toLowerCase(),
        label: definition.label,
        source: active?.id ?? null,
        roundsRemaining: Math.max(1, parseInt(roundsStr, 10) || 1),
        mods: definition.mods,
      };
      effectTarget.activeEffects = effectTarget.activeEffects || [];
      effectTarget.activeEffects.push(newEffect);
      if (concentrationCaster) {
        concentrationCaster.concentration.effectRefs.push({ participantId: effectTarget.id, effectId: newEffect.id });
      }
    }

    const removeEffectMatches = text.matchAll(/\[ETAT\s+FIN:([^:\]]+):([-\w]+)\]/gi);
    for (const match of removeEffectMatches) {
      const [, rawTargetId, effectId] = match;
      const effectTarget = resolveCombatParticipant(rawTargetId.trim());
      if (!effectTarget) continue;
      effectTarget.activeEffects = (effectTarget.activeEffects || []).filter(
        (e) => e.id !== effectId.toLowerCase(),
      );
    }

    // Action gratuite : [TOUR LIBRE] — question/observation du joueur qui ne
    // termine pas son tour (voir buildRulesPromptFragment). Consommé par
    // server.js juste après l'appel à askGM().
    if (/\[TOUR\s+LIBRE\]/i.test(text)) {
      gameState.freeAction = true;
    }

    // Fin : [COMBAT FIN]
    if (/\[COMBAT\s+FIN\]/i.test(text) && gameState.combat.active) {
      endCombat();
    }
  }

  // Fin de partie
  if (text.includes("[FIN]")) {
    gameState.finished = true;
  }
}

// Table de correspondance tolérante pour le champ caractéristique de
// [ZONE:...] (renforcement R2, docs/plans/integration-mj-local-ollama.md) —
// un modèle local moins strict que Claude peut renvoyer le mot complet ou une
// variante plutôt que l'abréviation SRD attendue (voir aussi la clarification
// R1 dans systems/dnd5e/index.js#buildRulesPromptFragment). Renvoie null si
// aucune correspondance, pour que l'appelant ignore la balise plutôt que de
// deviner une caractéristique au hasard.
const ABILITY_ALIASES = {
  str: "str", strength: "str", force: "str",
  dex: "dex", dexterity: "dex", dexterite: "dex", dextérité: "dex",
  con: "con", constitution: "con",
  int: "int", intelligence: "int",
  wis: "wis", wisdom: "wis", sagesse: "wis",
  cha: "cha", charisma: "cha", charisme: "cha",
};

function normalizeAbility(raw) {
  return ABILITY_ALIASES[String(raw || "").toLowerCase()] || null;
}

// Résout un identifiant de joueur fourni par le MJ, qui peut être soit
// l'identifiant technique (ex: "grondin"), soit le nom affiché (ex: "Grondin").
function resolvePlayer(rawId) {
  if (gameState.players[rawId]) return gameState.players[rawId];
  const idLower = rawId.toLowerCase();
  return Object.values(gameState.players).find((p) => p.name.toLowerCase() === idLower) || null;
}

// Résout un monstre ciblé par [CIBLE:...] pendant le tour d'un joueur, parmi
// les participants de combat vivants — même tolérance id/nom que
// resolvePlayer() ci-dessus.
function resolveMonsterParticipant(rawId) {
  const candidates = gameState.combat.participants.filter((p) => p.kind === "monster" && p.hp > 0);
  const byId = candidates.find((p) => p.id === rawId);
  if (byId) return byId;
  const idLower = rawId.toLowerCase();
  return candidates.find((p) => p.name.toLowerCase() === idLower) || null;
}

// Résout un participant de combat (joueur OU monstre) par id technique ou nom
// affiché, sans filtrer sur son statut (contrairement à
// resolveMonsterParticipant qui exclut les monstres morts) — cible d'un effet
// [ETAT:...]/[ETAT FIN:...] (phase 16), qui peut viser l'un ou l'autre.
function resolveCombatParticipant(rawId) {
  const idLower = rawId.toLowerCase();
  return (
    gameState.combat.participants.find((p) => p.id === rawId) ||
    gameState.combat.participants.find((p) => p.name.toLowerCase() === idLower) ||
    null
  );
}

// Ajoute un objet à l'inventaire d'un joueur (empile si empilable, sinon crée
// une nouvelle instance à chaque octroi).
function grantItem(player, catalogItem, quantity) {
  if (!player.inventory) player.inventory = [];
  if (catalogItem.stackable) {
    const existing = player.inventory.find((inst) => inst.itemId === catalogItem.id && !inst.equipped);
    if (existing) {
      existing.quantity += quantity;
      return;
    }
  }
  player.inventory.push({
    instanceId: nextInstanceId(player, catalogItem.id),
    itemId: catalogItem.id,
    quantity: catalogItem.stackable ? quantity : 1,
    equipped: false,
    state: {},
  });
}

/**
 * Renvoie le texte sans les balises techniques (pour affichage client).
 */
function stripTags(text) {
  return text
    .replace(/\[PV:[-\w]+:\d+\]/g, "")
    .replace(/\[JET\s+D20\s+REQUIS[^\]]*\]/gi, "")
    // Phase 5 : jet de compétence mécanisé, même oubli à éviter que pour les
    // balises listées ci-dessous (CIBLES SOIN/ETAT) lors des phases précédentes.
    .replace(/\[JET\s+DE\s+COMP[ÉE]TENCE[^\]]*\]/gi, "")
    .replace(/\[OBJET:[-\w]+:[-\w]+:\d+\]/g, "")
    .replace(/\[COMBAT\s+DEBUT:[^\]]+\]/gi, "")
    .replace(/\[COMBAT\s+FIN\]/gi, "")
    // Phase 15 : oublié à l'époque, corrigé en préparant la phase 22 (repéré
    // en testant [ZONE:...] en conditions réelles — la balise fuyait déjà en
    // narration joueur depuis la phase 15).
    .replace(/\[CIBLES\s+SOIN:[^\]]+\]/gi, "")
    .replace(/\[CIBLES:[^\]]+\]/gi, "")
    .replace(/\[CIBLE:[-\w]+\]/gi, "")
    // Phase 16 : même oubli que ci-dessus, corrigé en même temps.
    .replace(/\[ETAT\s+FIN:[^\]]+\]/gi, "")
    .replace(/\[ETAT:[^\]]+\]/gi, "")
    // Phase 22.
    .replace(/\[ZONE:[^\]]+\]/gi, "")
    .replace(/\[TOUR\s+LIBRE\]/gi, "")
    .replace(/\[FIN\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- Helpers ---------------------------------------------------------------

// Journalise l'usage renvoyé par le fournisseur MJ actif (voir mj-providers/,
// forme commune de `usage` — remplace l'ancien logCacheUsage() propre à
// Anthropic). Format différent par fournisseur : lecture/écriture de cache
// pour Claude, tokens/durée pour Ollama (pas de notion de cache).
function logProviderUsage(providerId, usage = {}) {
  if (providerId === "anthropic") {
    console.log(
      `[CACHE] lecture=${usage.cacheReadTokens || 0} ecriture=${usage.cacheWriteTokens || 0} plein_tarif=${usage.fullPriceTokens || 0}`,
    );
  } else {
    console.log(
      `[OLLAMA] tokens_prompt=${usage.promptTokens ?? "?"} tokens_reponse=${usage.responseTokens ?? "?"} duree_ms=${usage.durationMs ?? "?"}`,
    );
  }
}

module.exports = {
  askGM,
  openingNarration,
  parseTags,
  stripTags,
  resolveMonsterTurn,
  resolveTurnUndead,
  resolveHideBonusAction,
  resolveRageBonusAction,
  resolveBardicInspirationBonusAction,
};
