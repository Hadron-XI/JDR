# Audit complémentaire — les 12 classes

Complétait à l'origine `audit-sorts-capacites-talents.md` (qui couvrait Paladin/Clerc/Occultiste/Voleur) pour les 8 classes restantes du dataset SRD. **Ce document couvre désormais les 12 classes** : Voleur (§11), Clerc (§12), Paladin (§13) et Occultiste (§14) ont été ajoutés a posteriori avec un état vérifié directement dans le code courant — `audit-sorts-capacites-talents.md` date d'avant les phases 17-26 et s'est révélé **significativement obsolète** pour ces quatre classes (voir la note en tête de chaque section ajoutée). Sert de backlog pour l'inventaire "sorts et capacités de classe D&D 5E non câblés mécaniquement" (voir `docs/adr/systemes_jeu_multiples/24-*.md`/`25-*.md`, qui ont câblé une première tranche de cet inventaire, et `docs/adr/classes/*.md` pour les plans de câblage détaillés classe par classe).

**Voleur (§11)** : sa section dans `audit-sorts-capacites-talents.md` date d'avant les phases 21/24 et y est devenue **fausse sur deux points** — Attaque sournoise et Action rusée (Se cacher) y sont données comme totalement absentes alors qu'elles sont câblées depuis. §11 remplace cette entrée avec l'état courant du code, vérifié directement (pas déduit de l'ancien audit).

**État au 2026-07-31, après les phases 24/25** — mis à jour par rapport au rapport d'audit d'origine, qui datait sa mission avant ces deux phases : Inspiration bardique, Flexible Casting et Récupération arcanique, listées ci-dessous comme non câblées dans le rapport initial, sont **désormais partiellement ou totalement implémentées**. Les lignes correspondantes sont annotées `✅ phase 24`/`✅ phase 25` plutôt que corrigées silencieusement, pour que ce document reste un backlog fiable dans le temps.

**Correction par rapport à la méthode du rapport d'origine** : ce rapport supposait, en s'appuyant sur `audit-sorts-capacites-talents.md` §0, que les cantrips étaient buggés en combat et qu'aucun sort de soin n'était résolu en code — ces deux affirmations se sont révélées **obsolètes** (vérifié directement dans le code courant, pas dans l'audit) : les cantrips sont résolus normalement (`server.js`, branche `spell.level === 0`) et les 10 sorts à `healAtSlotLevel` du dataset sont résolus par `gm.js#resolvePlayerSpellHeal`. Ces deux points ne sont donc **pas** des lacunes spécifiques à Barde/Druide/Rôdeur/Ensorceleur/Magicien — ils fonctionnent comme pour Clerc/Paladin/Occultiste, aucune action requise.

## 1. Sorts par classe (`spell.classes[].index`, dataset complet)

| Classe | Nb sorts compatibles |
|---|---|
| Barde | 111 |
| Druide | 106 |
| Rôdeur | 37 (niv1-5, demi-lanceur, pas de cantrip — cohérent RAW) |
| Ensorceleur | 120 |
| Magicien | 204 |

Sorts à dégâts/sauvegarde (niveau ≥1 et cantrips) et sorts de soin (`healAtSlotLevel`) : résolus en code pour ces 5 classes exactement comme pour les autres (moteur générique, pas de branchement par classe). Sorts de buff/debuff/contrôle sans dégâts ni soin (Bless, Haste, Polymorph, Confusion...) : toujours narratifs, hors périmètre de ce document (voir la feuille de route "Phase E" du plan d'origine).

## 2. Personnages de test disponibles

Au moment du rapport d'origine, seul le Magicien avait un import de test jouable. **Un fichier d'import existe désormais pour chacune des 8 classes de ce document** : `campaigns/bard-test-import.json`, `campaigns/druid-test-import.json`, `campaigns/ranger-test-import.json`, `campaigns/sorcerer-test-import.json`, `campaigns/wizard-test-import.json`, `campaigns/barbarian-test-import.json`, `campaigns/fighter-test-import.json`, `campaigns/monk-test-import.json` — plus des scénarios de test dédiés : `campaigns/test-hors-combat-conversions.js` (Ensorceleur/Magicien, phases 25), `campaigns/test-combat-barbare-barde.js` (Barbare/Barde, phase 24). `campaigns/_exemple.js` reste un pur gabarit de schéma, pas une campagne jouable.

## 3. Barde

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Inspiration bardique | `levels-bard.json` `bardicInspirationDie` (d6→d12) | Oui — `resources.js`, clé `bardicInspiration` | **✅ phase 24** | **✅ phase 24** — action bonus ciblée, dé bonus sur le prochain jet d'attaque de la cible uniquement (écart RAW assumé : pas de jet de compétence/sauvegarde) | Fait |
| Song of Rest (dé de soin au repos court) | `songOfRestDie` (0→d12) | Non | Non | Non | Brancher sur `POST /rest` : si repos court et Barde présent, ajouter `songOfRestDie` PV à chaque participant reposé |
| Magical Secrets | `magicalSecretsMax5/7/9` | Non | Non | Non | Étendre le catalogue `knownSpells` sélectionnable à la montée de niveau pour inclure des sorts hors liste Barde |
| Jack of All Trades / Font of Inspiration / Countercharm / Superior Inspiration | `features[]` (niv2,5,6,20) | Non | Non | Non | Bloqué tant qu'aucun moteur de jet de compétence câblé n'existe (prérequis transversal, cf. don *Skilled*) |

## 4. Druide

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Wild Shape (Transformation animale) | `wildShapeMaxCr`, `wildShapeSwim`, `wildShapeFly` | **Absente de `RESOURCE_DEFINITIONS`** | Non | Non | Nouvelle entrée `resources.js: druid: [{key:"wildShape", restoredBy:"short", maxForLevel: () => 2}]` (RAW dès niv2) + route de bascule temporaire des stats de combat sur un profil de bête filtré par `wildShapeMaxCr` — explicitement différé depuis la phase 9 |
| Natural Recovery (Cercle de la Terre) | `subclass land-2` feature | Non | Non | Non | Lier à `/rest` : régénère des emplacements jusqu'à moitié niveau max, 1×/jour |
| Beast Spells / Archdruid | `features[]` niv18/20 | Non | Non | Non | Faible priorité — fin de progression |

## 5. Rôdeur

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Ennemi juré (Favored Enemy) | `favoredEnemies` (1→3) | Non (pas une ressource à charge RAW, un choix passif) | N/A | Non | Stocker le(s) type(s) choisi(s) dans `player.classChoices.favoredEnemies[]`, lu dans `resolvePlayerAttack` pour avantage aux jets contre ce type de créature |
| Explorateur-né (Natural Explorer) | `favoredTerrain` (1→3) | Non | Non | Non | Sans système de terrain/exploration modélisé, purement narratif aujourd'hui — pas d'accroche prioritaire |
| Primeval Awareness / Vanish / Feral Senses / Foe Slayer | `features[]` niv3/14/18/20 | Non | Non | Non | Nécessitent un état de zone/perception absent de `gameState` |
| Sorts | moteur générique | Emplacements générés dynamiquement (1-5, demi-lanceur) | Oui pour sorts à dégâts niv≥1 | Oui | Déjà câblé comme les autres lanceurs |

## 6. Ensorceleur

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Points de sorcellerie | `sorceryPoints` (0→20) | Oui — `resources.js`, clé `sorceryPoints` | **✅ phase 25** (Flexible Casting uniquement) | **✅ phase 25** — `POST /create-spell-slot` convertit points→emplacement | Fait pour Flexible Casting |
| Métamagie | `metamagicKnown` (0→4) | Aucun catalogue d'options dans les données | Non | Non | Créer `metamagic.json` (options + coût SP + effet) + paramètre optionnel dans `resolvePlayerAttack`/`resolvePlayerSpellSave` pour appliquer l'effet choisi — chantier séparé, explicitement hors périmètre des phases 24/25 |
| Sorcerous Restoration (niv20) | `features[]` | Non | Non | Non | Régénérer `sorceryPoints` à mi-niveau au repos court dans `/rest` |

## 7. Magicien

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Récupération arcanique | `arcaneRecoveryLevels` (1→10) | Oui — `resources.js`, clé `arcaneRecovery` | **✅ phase 25** | **✅ phase 25** — `POST /arcane-recovery`, validation en deux passes avant mutation | Fait |
| Spell Mastery / Signature Spell (niv18/20) | `features[]` | Non | Non | Non | Faible priorité — fin de progression |
| Sorts (cantrips/soins/buffs) | moteur générique, 204 sorts au catalogue (le plus gros total) | — | Oui pour dégâts/soins | Oui | Aucune accroche spécifique au-delà des correctifs transversaux déjà en place |

## 8. Barbare

Trois classes non-lanceuses (ou très peu) restaient hors audit : Barbare, Guerrier, Moine. Aucune n'a de résolution de sort à couvrir (le moteur générique dégâts/sauvegarde/soin, déjà vérifié pour les 9 autres classes, ne s'applique pas ici) — uniquement des capacités de classe.

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Rage (charges) | `classSpecific.rageCount` 2→9999 | Oui — `resources.js`, clé `rage` | **✅ phase 24** | **✅ phase 24** (bonus de dégâts fixe, mêlée à l'arme uniquement) | Fait |
| Résistance aux dégâts B/P/S en rage | Absente (pure RAW, non stockée) | Non | Non | Non — **explicitement différé en phase 24**, documenté en commentaire dans `resources.js` | Nécessite de faire transiter un type de dégâts jusqu'à `applyCombatDamage` (`resolveMonsterTurn` ET `resolveMonsterAreaSave`), potentiellement un changement de contrat de balise `[ZONE:...]` |
| Attaque téméraire (Reckless Attack) | Feature texte seule, niveau 2 | Non | Non | Non | Toggle par tour côté joueur accordant avantage aux attaques (et aux attaquants contre lui) — pas de champ `classSpecific` équivalent |
| Critique brutal | `classSpecific.brutalCriticalDice` 0→3 (seuils L9/13/17) | Non | Non | Non | Paramètre optionnel dans `rollDice()` pour ajouter N dés si crit + rage active |
| Rage sans fin / persistante / Défense sans armure / Frénésie (Berserker) | Features texte seules | Non | Non | Non | Défense sans armure → formule CA dédiée (`computePlayerArmorClass`, aujourd'hui purement générique) ; le reste demanderait un état de mort/agonie ou une brique sous-classe non modélisée |

## 9. Guerrier

**Aucune entrée `fighter` dans `RESOURCE_DEFINITIONS`** — la classe la plus en retard du dataset, aucune de ses capacités n'a de ressource définie (contrairement à Rage/Ki qui avaient au moins un pool prêt avant la phase 24).

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Second Souffle (Second Wind) | **Aucune** — feature texte seule, pas même un champ numérique dans `classSpecific` (confirmé : `fighter-1.classSpecific` ne contient que `actionSurges`/`extraAttacks`/`indomitableUses`) | Non | Non | Non | Ajouter `classSpecific.secondWindUses` aux données (absent), une entrée `RESOURCE_DEFINITIONS.fighter` (`restoredBy:"short"`), et une route qui applique `1d10+niveau` PV |
| Sursaut héroïque (Action Surge) | `classSpecific.actionSurges` 0→2 (dès L2) | Non | Non | Non | `RESOURCE_DEFINITIONS.fighter`, `restoredBy:"short"` ; consommation = autoriser un second appel `POST /action` dans le même tour — nécessite d'étendre l'économie d'action au-delà d'action/action bonus (phases 21/23) |
| Indomptable (Indomitable) | `classSpecific.indomitableUses` 0→3 (dès L9) | Non | Non | Non | Ressource à charges + relance de jet de sauvegarde raté, via `resolveMonsterAreaSave` (phase 22) déjà capable de résoudre des sauvegardes de joueur |
| Attaque supplémentaire | `classSpecific.extraAttacks` 0→3 (L5/11/20) | Non (multiplicateur d'attaques par tour, pas une ressource) | Non | Non | Boucler `resolvePlayerAttack` N fois par action — concerne aussi Paladin/Rôdeur/Barbare/Moine à haut niveau, pas spécifique au Guerrier |
| Styles de combat (Archerie/Défense/Combat en armes lourdes) | Features texte, mais implémentées comme des **dons génériques** | — | **✅ déjà câblé** (avant ce document) | **✅** — `gm.js`/`game-state.js` lisent `player.feats`, indépendamment de la classe qui les accorde | Fait — Combat à deux armes et Critique amélioré/supérieur (Champion) restent non câblés |

## 10. Moine

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Ki (points) | `classSpecific.kiPoints` 0→20 (dès L2) | Oui — `resources.js`, clé `ki` | **✅ phase 24** (Frappe étourdissante uniquement) | **✅ phase 24** | Fait pour Frappe étourdissante |
| Rafale de coups / Défense patiente / Pas du vent | Feature texte, coûte 1 Ki chacune (RAW) | Non câblées | Non | Non | Même registre que Frappe étourdissante (champ structuré + décompte Ki dans `resolvePlayerAttack`), une route par capacité |
| Arts martiaux (dé de dégâts) | `classSpecific.martialArts.diceCount/diceValue` 1d4→1d10 (paliers L5/11/17) | Non | Non | Non | Substituer le dé d'arme par `martialArts` dans `resolvePlayerAttack` quand l'arme est légère/à mains nues et `martialArts` > dé d'arme |
| Défense sans armure (Moine) | Feature texte, formule CA différente du Barbare (10+DEX+SAG) | Non | Non | Non | Même hook que Barbare (`computePlayerArmorClass`), formule spécifique |
| Déviation de projectiles | Feature L3 | Non | Non | Non | Réduction de dégâts sur attaque à distance encaissée dans `applyCombatDamage`, conditionnée à `classId==="monk"` |
| Chute en douceur (Slow Fall) | Feature L4 | Non | Non | Non | Hors périmètre — pas de mécanique de chute existante |
| Déplacement sans armure / Évasion / Corps parfait | `classSpecific.unarmoredMovement` 0→30, features L7/18/20 | Non | Non | Non | Nécessite une mitigation sur jet de sauvegarde de zone côté joueur, comme Esquive totale (Voleur, phase 22) mais généralisée hors classe |

**Aucun personnage Moine n'a été utilisé en combat réel** au-delà de l'import de test disponible — à vérifier manuellement avant de câbler d'autres capacités Ki.

## 11. Voleur

Non-lanceur de sorts dans ce jeu tel qu'implémenté (0 sort compatible dans le dataset, pas de sous-classe Arcane Trickster — confirmé indépendamment dans `audit-sorts-capacites-talents.md` §1, ce point-là reste exact). Contrairement à Barbare/Guerrier/Moine (§8-10), deux de ses capacités phares sont **déjà câblées** — la suite ci-dessous corrige l'audit précédent sur ces deux lignes précises.

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Attaque sournoise (Sneak Attack) | `classSpecific.sneakAttack.diceCount/diceValue` (1d6 → 10d6, niv1-19) | N/A (bonus conditionnel, pas une ressource à charge RAW) | **✅ déjà câblé** | **✅** — `gm.js:672-678`, déclenché sur arme fine ou à distance, 1×/tour (`gameState.combat.sneakAttackUsedThisTurn`, remis à zéro à chaque tour, `game-state.js:536`), dégâts additionnés au jet d'attaque réussi | Fait — contredit `audit-sorts-capacites-talents.md` §2, qui le donnait comme totalement absent (rapport antérieur, obsolète sur ce point) |
| Action rusée (Cunning Action) — Se cacher | Feature niveau 2 | N/A | **✅ déjà câblé** (phase 21) | **✅** — `resolveHideBonusAction` (`gm.js:999-1033`), jet de Discrétion vs perception passive du groupe de monstres, pose un effet `hidden` (avantage au prochain jet d'attaque) en cas de réussite ; case à cocher dédiée côté client (`game.js:1088-1094`) | Fait pour le volet Se cacher — contredit `audit-sorts-capacites-talents.md` §2 sur ce point aussi. Dash/Se désengager (2 autres options RAW de Cunning Action) sans accroche disponible : ce moteur de combat ne modélise ni déplacement ni position (pas de grille, pas d'état "engagé au corps à corps") — probablement narratif de façon durable, pas un manque à corriger |
| Expertise | Aucune donnée dédiée (mécanique RAW pure, pas de champ `classSpecific`) | Non | Non | Non | **Partagée avec le Barde** (Voleur niv1/6, Barde niv3/20) — voir `docs/adr/classes/bard.md` chantier C ; brique à construire une seule fois pour les deux classes |
| Esquive expéditive (Uncanny Dodge, niv5) | Feature texte seule | Non | Non | Non | Réaction qui réduit de moitié les dégâts d'une attaque subie — **aucune économie de réaction n'existe dans le moteur** (seuls action/action bonus sont modélisés, phases 21/23) ; nécessite soit un nouveau concept de réaction, soit un raccourci de type "case à cocher à réserver avant le tour ennemi" (modèle Se cacher) |
| Esquive totale (Evasion, niv7) | Feature texte seule | Non | Non | Non | **Faisable sans nouveau concept**, contrairement à ce qu'affirmait `audit-sorts-capacites-talents.md` §2 ("aucune gestion de sauvegarde de zone pour les joueurs", obsolète) : `resolveMonsterAreaSave` (`gm.js:838`) traite déjà des joueurs comme cibles de sauvegarde de zone (monstre → joueurs, balise `[ZONE:...]`). Reste à ajouter : si `ability === "dex"` et cible Voleur niveau ≥7, transformer réussite en "aucun dégât" et échec en "moitié dégâts" au lieu de la règle générique |
| Fiabilité (Reliable Talent, niv11) | Feature texte seule | Non | Non | Non | Un jet de compétence maîtrisée inférieur à 10 est traité comme 10 — extension ciblée de `resolveSkillCheck`, même fonction que Jack of All Trades côté Barde (`docs/adr/classes/bard.md` chantier B) |
| Perception aveugle (Blindsense, niv14) | Feature texte seule | Non | Non | Non | Sens passif (détecte les créatures cachées à 10 pieds) — aucun état de furtivité/position modélisé au-delà de l'effet `hidden` posé par Se cacher ; accroche possible mais mineure, faible priorité |
| Esprit fuyant (Slippery Mind, niv15) | Feature texte seule | Non | Non | Non | Maîtrise aux jets de sauvegarde SAG — la maîtrise de sauvegarde est aujourd'hui figée par classe (`classes.json#savingThrows`, lue `gm.js:848`/`game-state.js:461`), aucun mécanisme de maîtrise de sauvegarde "bonus" accordée par une feature de niveau ; nécessite un nouveau champ (ex. `player.bonusSavingThrowProficiencies`) lu aux mêmes endroits |
| Insaisissable (Elusive, niv18) | Feature texte seule | Non | Non | Non | Aucun attaquant n'a l'avantage contre ce Voleur sauf s'il est incapable d'agir — hook ciblé dans le calcul d'avantage de `resolvePlayerAttack`/`grantsAdvantageToAttackers` (annuler l'avantage si la cible est ce Voleur et n'est pas incapacitée), petit chantier isolé |
| Coup de chance (Stroke of Luck, niv20) | Feature texte seule | Non | Non | Non | 1×/repos court : transforme un jet de compétence/attaque raté en 20 naturel, ou un jet manqué de peu en réussite. Même registre que l'Indomptable du Guerrier (§9) — ressource à charge + relance/override de jet, pas de nouveau concept transversal |

## 12. Clerc

**`audit-sorts-capacites-talents.md` §2 est significativement obsolète sur cette classe** : donnait Channel Divinity comme "défini, affiché, jamais consommé" — **faux depuis la phase 14 ou antérieure** (non datée précisément, mais nettement avant la rédaction de cet audit) : `resolveTurnUndead` (`gm.js:946-984`) et le décompte de charge (`server.js:1345-1389`, champ structuré `channelDivinity` sur `POST /action`) sont pleinement fonctionnels.

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Conduit Divin — Renvoi des morts-vivants | `classSpecific.channelDivinityCharges` (0→3, niv2/6/18) | Oui — `resources.js`, clé `channelDivinity` | **✅ déjà câblé** | **✅** — `gm.js:946-984` : jet de sauvegarde SAG de chaque mort-vivant du combat, échec → effrayé 10 rounds (fuite) | Fait — contredit `audit-sorts-capacites-talents.md` §2, obsolète sur ce point |
| Destruction des morts-vivants (Destroy Undead) | `classSpecific.destroyUndeadCr` (0→4, niv5/8/11/14/17) | N/A (seuil, pas une ressource) | Non | **Non** — `resolveTurnUndead` ne fait qu'effrayer, ne vérifie jamais `destroyUndeadCr` pour détruire automatiquement un mort-vivant de CR suffisamment bas sur un échec | Vraie lacune : dans `resolveTurnUndead`, sur un échec de sauvegarde, si `monster.challengeRating <= destroyUndeadCr` → détruire directement (`applyCombatDamage` avec des dégâts = PV actuels, ou un chemin dédié) au lieu de poser Effrayé |
| Conduit Divin — Préserver la vie (sous-classe Vie) | `channel-divinity-preserve-life` (subclass) | Non | Non | Non | Texte seul (phase 26, `subclass-features.js`) — câblage mécanique = chantier séparé |
| Intervention divine (niv10/20) | Feature texte seule | Non | Non | Non | Invoque un miracle arbitraire déterminé par le MJ — aucune mécanique vérifiable possible sans un système de "requête au MJ avec chance de succès par niveau", faible priorité, fin de progression |
| Sorts (cantrips/soins/buffs), le plus gros catalogue (105 sorts) | Moteur générique | — | Oui pour dégâts/soins | Oui | Aucune accroche spécifique au-delà des correctifs transversaux déjà en place |
| Sorts préparés / Incantation rituelle | `knownSpells` aujourd'hui figé aux choix de création (jamais mis à jour) | — | — | — | **Couvert par `docs/adr/classes/wizard.md`** (chantiers 1 et 2, brique partagée Clerc/Druide/Paladin/Magicien pour les sorts préparés ; Clerc/Barde/Druide/Magicien pour l'incantation rituelle) — pas un chantier séparé ici |

## 13. Paladin

**`audit-sorts-capacites-talents.md` §2/§4 est significativement obsolète sur cette classe** : donnait Divine Smite comme "totalement absent" et Lay on Hands comme "jamais dépensé" — **les deux sont faux**, câblés depuis (phase antérieure à cet audit, non datée précisément) : `smiteSlotLevel`/`smiteDamage` (`gm.js:687-696`, `server.js:1306-1320`) et `layOnHands` (`server.js:1322-1377`, `applyHeal`) fonctionnent de bout en bout.

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Châtiment Divin (Divine Smite) | Emplacements de sort standard | Oui — emplacements de sort | **✅ déjà câblé** | **✅** — `gm.js:687-696`, dégâts radiants supplémentaires sur un coup réussi, `1 + slotLevel` d6 (plafond 5) | Fait — contredit `audit-sorts-capacites-talents.md` §2, obsolète sur ce point |
| Apposition des mains (Lay on Hands) | `layOnHands`, `maxForLevel: level*5` | Oui — `resources.js` | **✅ déjà câblé** | **✅** — `server.js:1322-1377`, soin ciblé via `applyHeal`, montant au choix plafonné au pool restant | Fait — contredit `audit-sorts-capacites-talents.md` §2, obsolète sur ce point. **Non câblé en revanche** : le volet "dépenser 5 PV du pool pour guérir une maladie/neutraliser un poison" — aucun système de maladie/poison actif n'existe, faible priorité |
| Sens divin (Divine Sense) | Feature niv1, `1 + mod CHA` usages/repos long | Non | Non | Non | Même statut que Primeval Awareness (`docs/adr/classes/ranger.md`) : détecte des créatures/lieux dans un rayon donné, mais aucun état de monde/carte n'existe pour vérifier quoi que ce soit — décompte de charge câblable, réponse laissée au MJ |
| Style de combat | Features texte, dons génériques | — | **✅ déjà câblé** | **✅** — même mécanisme que le Guerrier/Rôdeur, indépendant de la classe qui l'accorde | Fait |
| Attaque supplémentaire (niv5) | `features[]` | — | — | — | **Couvert par `docs/adr/classes/fighter.md`** chantier 4 (transversal) — bénéficie automatiquement, plafonné à +1 attaque (pas de scaling au-delà, contrairement au Guerrier) |
| Santé divine (Divine Health, niv3) | Feature texte seule | Non | Non | Non | Immunité aux maladies — aucun système de maladie, no-op assumé |
| Aura de protection (niv6) / Aura de courage (niv10) | `classSpecific.auraRange` (0→30, niv1/6/18) | Non | Non | Non | **Jamais câblées, aucune mention dans l'audit d'origine.** Bon candidat pour le panneau "Auras" déjà anticipé (mais pas construit) lors du chantier Réactions du Voleur (`docs/adr/classes/rogue.md`, hors périmètre explicite à l'époque) — Aura de protection (bonus CHA aux jets de sauvegarde des alliés à portée) et Aura de courage (immunité à la peur pour soi et alliés à portée) sont toutes deux des effets **passifs toujours actifs** tant que le Paladin est conscient, pas des réactions à cocher — le panneau devrait donc plutôt afficher un état qu'un interrupteur, nuance à trancher à la conception |
| Châtiment Divin amélioré (niv11) | Feature texte seule | N/A (passif) | N/A | Non | +1d8 radiant systématique sur toute attaque de mêlée réussie, cumulable avec un Châtiment Divin actif — petite extension de la branche déjà câblée `gm.js:687-696` |
| Toucher purificateur (Cleansing Touch, niv14) | Feature texte seule, `mod CHA` usages/repos long | Non | Non | Non | Met fin à un sort actif sur soi/un allié consentant — câblable : retire les `activeEffects` liés à un sort en cours (ex. annuler un Entravé posé par une sauvegarde ratée), système `activeEffects` déjà en place depuis la phase 16 |
| Serment Sacré — Dévotion (sous-classe) | Aura de dévotion, Arme sacrée, Renvoi des impies | Non | Non | Non | Texte seul (phase 26). Aura de dévotion rejoindrait le même panneau "Auras" qu'Aura de protection/courage si construit |

## 14. Occultiste (Warlock)

**`audit-sorts-capacites-talents.md` §1/§2 est significativement obsolète sur cette classe** : donnait Mystic Arcanum comme "totalement non câblé" et les Invocations occultes comme "absentes du modèle de données/jeu" — **les deux affirmations sont dépassées** par les phases 18/19 (antérieures à cet audit, non datées précisément dans le document d'origine) : Mystic Arcanum est câblé de bout en bout (`server.js:1259-1272`, court-circuit d'emplacement dédié `mysticArcanum{N}`) et 6 invocations existent avec 2 effets mécaniques réels.

| Capacité | Donnée présente | Ressource définie ? | Consommable en jeu ? | Effet appliqué ? | Accroche mécanique |
|---|---|---|---|---|---|
| Pact Magic (emplacements) | Générés dynamiquement, `restoredBy: "short"` | Oui | **✅ déjà câblé** | **✅** | Fait — seul point resté exact dans l'ancien audit |
| Arcanum mystique (Mystic Arcanum) | `classSpecific.mysticArcanumLevel6-9` (niv11/13/15/17) | Oui — `resources.js` | **✅ déjà câblé** | **✅** — `server.js:1259-1272`, castable à son propre niveau uniquement, sans emplacement classique | Fait — contredit `audit-sorts-capacites-talents.md` §1, obsolète sur ce point |
| Invocations occultes — Rafale occulte amplifiée (Agonizing Blast) | `invocations.json` | N/A (passif si connue) | N/A | **✅** — `gm.js:705-707`, +mod CHA aux dégâts d'Eldritch Blast | Fait |
| Invocations occultes — Armure des ombres (Armor of Shadows) | `invocations.json`, `effect.type: "at-will-spell"` | N/A | N/A | **✅** — `atWillSpellsFor` (`server.js:444-450`), Mage Armor castable à volonté | Fait |
| Invocations occultes — 4 autres (Devil's Sight, Beast Speech, Mask of Many Faces, Repelling Blast) | `invocations.json`, `effect: null` | — | — | — | **Délibérément narratives**, même convention que `feats.json` (`effect: null` = pas de mécanique modélisée) — pas un oubli, à confirmer au cas par cas si une accroche devient pertinente (ex. Repelling Blast nécessiterait un système de position/poussée, absent) |
| Faveur du sombre mécène (Pact Boon, niv3) | **Aucune** — `features.json#pact-boon` n'est qu'un texte générique ("choisissez l'une des features suivantes"), les trois options (Pacte de la Lame/Chaîne/Grimoire) ne sont **pas individuellement présentes dans le dataset importé** | Non | Non | Non | Vraie lacune de données, pas seulement de câblage : contrairement aux invocations/talents, ce choix n'a jamais été retranscrit à la main dans `systems/dnd5e/data/`. Premier pas nécessaire : écrire les 3 options (effet structuré) avant tout câblage, sur le modèle de `invocations.json`/`feats.json` |
| Maître occulte (Eldritch Master, niv20) | Feature texte seule | Non | Non | Non | Régénère tous les emplacements Pact Magic dépensés, 1×/jour, hors combat — même registre que Sorcerous Restoration/Récupération arcanique (`docs/adr/classes/sorcerer.md`/`wizard.md`), câblage direct par analogie |
| Sombre Mécène — Fiélon (sous-classe) | Bénédiction/Chance du Sombre Mécène, Résilience infernale, Renvoi des impies | Non | Non | Non | Texte seul (phase 26) |

## Constat transversal (mis à jour, 12 classes)

**Câblé depuis les phases 24/25** : Rage — bonus de dégâts (Barbare), Frappe étourdissante (Moine), Inspiration bardique (Barde), Flexible Casting (Ensorceleur), Récupération arcanique (Magicien). Les styles de combat (Archerie/Défense/Combat en armes lourdes/Combat robuste) étaient déjà câblés avant ce document, via le système de dons générique — donc le Guerrier en bénéficie sans code dédié. **Câblé depuis la phase 21** (antérieure à ce document mais jamais réconciliée avec `audit-sorts-capacites-talents.md` avant §11 ci-dessus) : Attaque sournoise et Action rusée — Se cacher (Voleur).

**Note de mise à jour** : les 12 classes ont désormais chacune un plan de câblage détaillé dans `docs/adr/classes/*.md` — la liste ci-dessous (écrite avant ces documents) reste comme résumé rapide, mais les plans par classe font foi en cas d'écart (ex. Expertise est en réalité niv1/6 Voleur et niv3/10 Barde, pas niv3/20 comme écrit initialement ici).

**Chantiers transversaux les plus significatifs**, par ordre approximatif d'impact perçu en jeu — tous désormais planifiés :
- **Attaque supplémentaire** (Guerrier/Paladin/Rôdeur/Barbare/Moine à haut niveau) — planifié dans `docs/adr/classes/fighter.md` chantier 4.
- **Sorts préparés + Incantation rituelle** (Clerc/Druide/Paladin/Barde/Magicien) — pas identifié dans la rédaction initiale de ce document ; planifié dans `docs/adr/classes/wizard.md` chantiers 1-2, corrige au passage un blocage préexistant (Clerc/Druide/Paladin figés sur leurs sorts de création, sans accès à leur liste de classe complète).
- **Réactions** (Esquive expéditive du Voleur, Protection et Déviation de projectiles depuis) — panneau générique conçu dans `docs/adr/classes/rogue.md`, réutilisé par `fighter.md` et `monk.md`.
- **Panneau "Auras"** (Aura de protection/courage du Paladin) — anticipé mais pas construit lors du chantier Réactions, toujours en attente d'un document `docs/adr/classes/paladin.md`.
- **Avantage/désavantage aux jets de sauvegarde** (`resolveSavingThrow` ne les lit jamais) — bloque Countercharm (Barde), Heightened Spell (Ensorceleur), Danger Sense (Barbare), le volet sauvegarde de Défense patiente (Moine) : quatre chantiers différents qui convergent vers la même brique.
- **Wild Shape** (Druide) et **Résistance de Rage** (Barbare) — planifiés dans leurs documents respectifs.
- **Métamagie** (Ensorceleur) et **Pact Boon** (Occultiste) — catalogues de données à écrire à la main avant tout câblage (sur le modèle de `invocations.json`/`feats.json`).
- **Destruction des morts-vivants** (Clerc, `destroyUndeadCr` jamais lu) — repéré tardivement, pas encore dans un document dédié.

Chantiers plus légers, un par un, sans dépendance transversale : Rafale de coups/Défense patiente (volet désavantage)/Arts martiaux (Moine), Ennemi juré/Explorateur-né/Vanish (Rôdeur), Song of Rest (Barde), Second Souffle/Indomptable/styles de combat isolés (Guerrier).
