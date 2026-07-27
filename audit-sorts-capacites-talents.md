# Audit — Sorts, capacités de classe et talents (Paladin, Clerc, Occultiste, Voleur)

Portée : code réel du système `dnd5e` (pas les ADR de planification). Fichiers inspectés :
`systems/dnd5e/rules-engine.js`, `systems/dnd5e/resources.js`, `systems/dnd5e/index.js`,
`systems/dnd5e/data/classes.json`, `systems/dnd5e/data/levels/levels-{paladin,cleric,warlock,rogue}.json`,
`systems/dnd5e/data/spells.json`, `systems/dnd5e/data/feats.json`, `systems/dnd5e/data/conditions.json`,
`game-state.js`, `server.js`, `gm.js`, `public/game.js`.

---

## 0. Ce qui est câblé mécaniquement en combat, en résumé (contexte indispensable)

Avant d'entrer dans le détail par classe, un fait transversal détermine tout le reste de l'audit :

- `server.js` route `POST /action` accepte optionnellement `{ spellId, slotLevel }`. Si présents, le
  serveur vérifie le sort connu, le niveau d'emplacement (`slotLevel >= spell.level`), décrémente
  `player.resources.spellSlot{N}.current` (`server.js:839`), puis passe l'objet `castSpell` à `askGM()`.
- `gm.js` (`resolvePlayerAttack`, ligne 448, et `resolvePlayerSpellSave`, ligne 510) résout **en code**,
  jamais par le MJ IA : jet d'attaque + dégâts (`spell.damage.damageAtSlotLevel`) pour les sorts à
  attaque (ex. Guiding Bolt, Eldritch Blast à niveau ≥1 théorique), et jet de sauvegarde + dégâts
  (`spell.dc`, `dcSuccess: "half"/"none"`) pour les sorts à zone/sauvegarde (ex. Hellish Rebuke).
- **Mais ce mécanisme ne couvre que les sorts à emplacement (niveau ≥ 1) qui infligent des DÉGÂTS.**
  Trois trous structurels, vérifiés dans le code :
  1. **Cantrips exclus du sélecteur** (`server.js:819-821` : *"Les sorts mineurs (cantrips) ne passent
     pas par ce sélecteur"*) → aucun `castSpell` n'est jamais construit pour un cantrip. Si un joueur
     lance Sacred Flame ou Eldritch Blast en combat, le MJ tague quand même `[CIBLE:...]` (le prompt
     système le lui demande explicitement), mais `resolvePlayerAttack()` reçoit `castSpell = null` et
     retombe **sur la branche arme équipée** (ligne 469-481) : dégâts, bonus et étiquette d'attaque
     seront ceux de l'arme en main, pas ceux du cantrip. C'est un bug de résolution silencieux, pas
     une simple lacune de couverture.
  2. **Aucune résolution de soin.** Il n'existe nulle part dans `gm.js`/`server.js` de lecture de
     `spell.heal_at_slot_level` (grep négatif confirmé). Cure Wounds, Prayer of Healing, Mass Cure
     Wounds sont donc de purs objets de catalogue : le MJ IA doit lui-même décider du montant soigné
     et émettre à la main la balise `[PV:id_joueur:valeur]` — sans jet de dé vérifiable, sans lien
     avec l'emplacement dépensé.
  3. **Aucune résolution hors dégâts/soins.** Bless, Shield of Faith, Command, Hold Person (bonus/malus,
     conditions, contrôle) n'ont aucune mécanique de code : ni durée trackée, ni état posé dans
     `gameState`, ni consultation de `conditions.json` en dehors de sa fonction de texte descriptif
     lisible par un humain (le fichier n'est jamais importé par `gm.js`/`server.js`/`game-state.js`
     — confirmé par grep). Tout est délégué au roleplay du MJ IA.

- Les ressources de classe (`RESOURCE_DEFINITIONS` dans `resources.js` : rage, ki, Channel Divinity,
  sorcery points, bardic inspiration, Lay on Hands, arcane recovery) sont **définies** (maximum par
  niveau) et **affichées** en lecture seule côté client (`public/game.js:676-699`, jauges sans bouton
  d'action), et **restaurées** par `POST /rest` (`server.js:1046-1126`, générique via `restoredBy`).
  Mais **aucune route ne les décrémente jamais** (grep sur `.current -=` dans tout le repo : la seule
  occurrence est `castSpell.slot.current -= 1` pour les emplacements de sorts, `server.js:839`). Rage,
  Channel Divinity et Lay on Hands sont donc des compteurs qui ne descendent jamais tout seuls — un
  joueur peut prétendre les utiliser à l'infini sans que le nombre affiché ne change, sauf si un
  humain modifie l'état à la main.

Ce constat structurel conditionne toute la suite : la plupart des "capacités de classe" listées plus
bas sont dans cette situation (définies, affichées, jamais consommées).

---

## 1. SORTS par classe

### Comptes totaux (filtrage `spell.classes[].index` dans `spells.json`, 319 sorts au total dans le dataset)

| Classe | Nb sorts compatibles | Répartition par niveau |
|---|---|---|
| Paladin | 31 | niv1: 11, niv2: 8, niv3: 6, niv4: 3, niv5: 3 (pas de cantrip, cohérent RAW) |
| Clerc | 105 | cantrips(0): 7, niv1: 15, niv2: 17, niv3: 19, niv4: 8, niv5: 13, niv6: 10, niv7: 8, niv8: 4, niv9: 4 |
| Occultiste (Warlock) | 64 | cantrips(0): 7, niv1: 7, niv2: 10, niv3: 11, niv4: 4, niv5: 4, niv6: 7, niv7: 4, niv8: 5, niv9: 5 |
| Voleur (Rogue) | 0 | — |

**Voleur / Arcane Trickster** : `classes.json` liste bien `rogue.subclasses = [{ index: "thief", name: "Thief" }]`
— **une seule sous-classe présente dans le dataset, Thief**. Arcane Trickster n'existe pas dans
`classes.json` ni dans `levels-rogue.json` (aucune occurrence de "arcane" trouvée par grep), et aucun
sort n'a `rogue` dans `spell.classes`. Le Voleur est donc bien un non-lanceur de sorts dans ce jeu tel
qu'implémenté aujourd'hui — pas de cas particulier à traiter.

### Cohérence des emplacements de sorts (`spellSlotDefinitionsForClass` dans `resources.js`)

Les paliers d'emplacements générés dynamiquement pour Paladin/Clerc/Warlock couvrent 1-5 (Paladin,
demi-lanceur RAW), 1-9 (Clerc), 1-5 (Warlock, Pact Magic RAW — la table de progression Warlock plafonne
réellement à des emplacements de niveau 5 même à haut niveau de personnage, remplacés par les Mystic
Arcanum niveau 6-9 hors emplacement). Comme les sorts de niveau 6-9 du Clerc/Warlock existent dans
`spells.json` (ex. cleric niv9: 4 sorts) mais que `spellSlotDefinitionsForClass` scanne 1-9 pour toutes
les classes lanceuses, ces paliers apparaissent correctement pour le Clerc. **Pour le Warlock, les
Mystic Arcanum (sorts niveau 6-9, un par niveau, castable 1×/repos long sans emplacement) ne sont PAS
modélisés du tout** : ni dans `RESOURCE_DEFINITIONS.warlock` (absent), ni dans le flux `/action`
(`slotLevel` doit être `>= spell.level` et `<= 9`, mais aucun emplacement `spellSlot6-9` n'existe jamais
pour le Warlock puisque `levels-warlock.json` ne les remplit jamais dans le bloc `spellcasting` — donc
un Warlock de haut niveau ne peut mécaniquement JAMAIS lancer un sort de niveau 6+ via le sélecteur
structuré, alors que `classSpecific.mysticArcanumLevel6-9` existe bien dans les données de niveau et
n'est utilisé nulle part dans `resources.js` ni ailleurs). C'est un cas limite réel à corriger.

### Statut d'implémentation — regroupement avec exemples représentatifs

**A. Résolus mécaniquement de bout en bout (jet + dégâts + décompte d'emplacement)**
- Sorts à attaque, niveau ≥1 : *Guiding Bolt* (Clerc), et tout sort à `attackType` défini avec
  `damageAtSlotLevel`.
- Sorts à sauvegarde avec dégâts, niveau ≥1, mono ou multi-cible : *Hellish Rebuke* (Warlock,
  DEX save, moitié dégâts en cas de réussite `dcSuccess:"half"`), sorts de zone type cône/sphère qui
  toucheraient plusieurs monstres (`[CIBLES:id1,id2]`).
- Exemple atypique bien couvert : un sort de zone à N cibles ne pose aucun problème de code car
  `resolvePlayerSpellSave` boucle sur `targetIds` et traite chaque monstre indépendamment.

**B. Catalogue consultable, effet non résolu par le code (entièrement roleplay MJ)**
- Sorts de soin : *Cure Wounds*, *Prayer of Healing*, *Mass Cure Wounds* (Clerc) — `heal_at_slot_level`
  présent dans les données mais jamais lu par le code.
- Sorts de buff/debuff sans dégâts : *Bless*, *Shield of Faith*, *Spiritual Weapon* (dégâts par tour
  hors combat structuré d'attaque directe du lanceur — nécessiterait un pseudo-participant persistant,
  absent), *Command*, *Hold Person* (pose une condition "Charmed/Paralyzed" qui n'existe dans
  `gameState` nulle part — `conditions.json` n'est importé par aucun module de logique).
- Concentration : le champ `concentration: true/false` existe dans les données (ex. Spirit Guardians,
  Bless, Hold Person, Shield of Faith) mais **n'est tracké nulle part** — pas de mécanisme qui
  interrompt une concentration sur un coup encaissé, pas de durée décomptée tour par tour.
- Cantrips : catalogués (`getSpells()`) et affichés côté client sans sélecteur d'emplacement (normal,
  ils sont à volonté), mais **leur résolution en combat est buggée** : voir point 0.1 ci-dessus
  (retombe sur les stats de l'arme équipée faute de `castSpell`).

**C. Cas limites/atypiques à signaler**
- *Mystic Arcanum* (Warlock, niveaux 6-9) : donnée déclarée (`classSpecific.mysticArcanumLevel6-9`
  dans `levels-warlock.json`) mais entièrement absente de `resources.js` et du flux de cast — aucun
  moyen mécanique de lancer un sort de niveau 6+ en tant que Warlock aujourd'hui.
- *Spirit Guardians* (Clerc) : `range: "Self"`, aura autour du lanceur — pas de champ `area_of_effect`
  dans les données malgré un effet de zone RAW (10 pieds de rayon autour du lanceur) ; comme il n'y a
  pas de dégâts par tour automatiques codés (pas de "dégâts de zone passive"), ce sort reste
  entièrement narratif de toute façon.
- Sorts avec état inhabituel (`dcSuccess: "none"`, pas de dégâts même en cas d'échec) comme *Command*,
  *Hold Person* : le code de `resolvePlayerSpellSave` gère bien `dcSuccess` mais si `spell.damage` est
  absent (cas de ces deux sorts), `damageDice` vaut `null` et la fonction retourne une ligne de jet de
  sauvegarde à 0 dégâts sans jamais poser l'effet de contrôle réel (Charmed/Paralyzed) — le sort
  "fonctionne" mécaniquement pour le jet, mais son effet de jeu (empêcher d'agir) n'est appliqué par
  rien.

---

## 2. CAPACITÉS DE CLASSE

| Capacité | Classe | Ressource définie (resources.js) | Consommable en jeu ? | Repos qui la restaure ? |
|---|---|---|---|---|
| Channel Divinity (+ options RAW : Turn Undead, etc.) | Clerc | Oui — clé `channelDivinity`, `restoredBy:"short"` | **Non.** Aucune route ne décrémente `current`. Affiché en jauge lecture seule (`public/game.js:676-699`). | Oui, générique via `/rest` (`restoredBy === "short"` restaure `current = max`) — mais restaurer une ressource jamais dépensée n'a pas d'effet observable. |
| Lay on Hands (Apposition des mains) | Paladin | Oui — clé `layOnHands`, `maxForLevel: level*5`, `restoredBy:"long"` | **Non.** Aucune route de soin ne débite ce pool. | Oui (repos long), même remarque. |
| Divine Smite | Paladin | **Aucune** — ni ressource dédiée, ni logique de bonus de dégâts au moment d'un jet d'attaque réussi qui consommerait un emplacement | Non | N/A — n'existe pas dans le code |
| Invocations occultes (Eldritch Invocations) | Occultiste | **Aucune** — `classSpecific.invocationsKnown` est une donnée de niveau (nombre connu) mais il n'existe ni catalogue d'invocations, ni sélection, ni effet câblé | Non | N/A |
| Arcane Arcanum | Occultiste | Voir section 1 — donnée présente, aucun mécanisme de cast | Non | N/A |
| Attaque sournoise (Sneak Attack) | Voleur | **Aucune** — ce n'est normalement pas une ressource à charge (RAW : bonus conditionnel 1×/tour), et le code ne modélise même pas le bonus conditionnel : grep sur "sneakAttack"/"Sneak Attack" dans `server.js`, `gm.js`, `game-state.js`, `rules-engine.js` → zéro résultat en dehors des données brutes (`levels-rogue.json.classSpecific.sneakAttack.diceCount/diceValue`). | Non — aucun calcul de dégâts bonus nulle part | N/A |
| Action rusée (Cunning Action) | Voleur | Non modélisée (pas de notion d'action bonus/économie d'actions dans le moteur de combat, qui ne gère que attaque/sort/cible par tour) | Non | N/A |
| Esquive totale (Evasion) | Voleur | Non modélisée (pas de logique de mitigation sur jet de sauvegarde de zone : `resolvePlayerSpellSave` ne traite que les monstres comme cibles de sauvegarde, jamais les joueurs) | Non | N/A |

**Résumé** : sur toutes les capacités de classe candidates listées par l'utilisateur, **aucune n'atteint
le niveau "Rage du Barbare / Second Souffle du Guerrier"** pris comme référence d'implémentation réelle
(ressource + décompte + effet appliqué). Channel Divinity et Lay on Hands sont à mi-chemin : la
*ressource* existe et se restaure correctement au repos, mais rien ne la *consomme* ni n'en tire un
*effet*. Divine Smite, Invocations, Mystic Arcanum, Sneak Attack, Cunning Action, Evasion sont à l'état
de simple texte de règles (`classSpecific` ou fluff), sans aucun code de résolution.

**Important à noter côté positif** : le moteur de combat (`resolvePlayerAttack`/`resolvePlayerSpellSave`)
est un socle solide et générique — jets d'attaque, dégâts, sauvegardes, critiques, mort/agonie sont
tous résolus en code pur, indépendamment du système de classes. Accrocher Sneak Attack ou Divine Smite
dessus est un ajout ciblé (quelques lignes dans `resolvePlayerAttack`), pas une refonte.

---

## 3. TALENTS (feats.json — 12 entrées, liste complète)

Le fichier `feats.json` est un import SRD brut : chaque entrée a un `description` textuel et un champ
`"effect": null` systématique — **aucun talent n'a d'effet structuré, même à l'état d'ébauche.** Il n'y
a par ailleurs **aucun mécanisme de sélection ou de stockage des feats** relié à ce catalogue dans le
flux de jeu normal : `game-state.js` a bien un champ `player.feats` (lu/écrit dans
`loadCampaign()`/`checkLevelUp()`/`db.upsertCampaignCharacter`), mais rien dans `server.js` ne permet
à un joueur de *choisir* un feat (pas de route `/feat` ni de bloc dans `/level-up`), et rien ne lit
`player.feats` pour en tirer un effet de jeu.

| Talent | Accroche mécanique proposée |
|---|---|
| Alert | Bonus de maîtrise à l'initiative → modifier `dnd5eRules.rollInitiative()` pour accepter un bonus optionnel lu depuis `player.feats`. |
| Magic Initiate | Ajout de 2 cantrips + 1 sort niveau 1 castable sans emplacement → étendre `knownSpells` à la création/sélection de feat, et gérer "castable une fois sans emplacement" comme un pseudo-emplacement à 1 charge/repos long dans `resources.js`. |
| Savage Attacker | Relance des dés de dégâts d'arme et garde le meilleur → paramètre optionnel dans `rollDice()`/`resolvePlayerAttack()` (proche du mécanisme critique existant qui double déjà le nombre de dés). |
| Skilled | Proficiences supplémentaires → n'a de sens qu'avec un système de jets de compétence câblé, qui n'existe pas encore (les tests de compétence sont aujourd'hui purement narratifs, gérés par `[JET D20 REQUIS]` + interprétation MJ). |
| Grappler | Avantage au jet d'attaque contre cible agrippée → nécessite une notion d'état "grappled" dans `gameState.combat.participants`, qui n'existe pas (aucun état de combat autre que hp/ac/kind aujourd'hui) ; `conditions.json` a la donnée descriptive mais pas de champ dans les participants pour la porter. |
| Archery / Defense / Great Weapon Fighting / Two Weapon Fighting (styles de combat) | Bonus fixes (+2 attaque distance, +1 CA, relance 1-2, dégâts arme légère) → chacun est un `if` ciblé dans `resolveAttackRoll`/`armorClass`/`rollDice`/`resolvePlayerAttack`, conditionné à un feat/style choisi stocké sur le joueur — le point dur est qu'il n'existe aujourd'hui aucun stockage de "style de combat choisi" séparé de `feats`. |
| Boon of Combat Prowess / Dimensional Travel / Fate / Irresistible Offense / Night Spirit / Truesight (dons épiques niveau 19+) | Hors de portée pratique à court terme (personnages de campagne courte, niveau 19 improbable) — accroche mécanique : ASI +1, plus effets spéciaux (téléportation, relance de d20, résistance) qui demanderaient chacun un état de combat dédié (charge unique par repos, résistance de dégâts par type) actuellement absent du moteur. |

---

## 4. SYNTHÈSE FINALE

| Classe | Nb sorts compatibles | Capacités clés (RAW) | Solide aujourd'hui | Manque pour un lien mécanique complet |
|---|---|---|---|---|
| **Paladin** | 31 (niv1-5, pas de cantrip) | Divine Sense, Lay on Hands, Divine Smite, Auras | Emplacements de sorts définis et décomptés pour les sorts à dégâts ; jets d'attaque/sauvegarde et dégâts entièrement en code. | Lay on Hands n'a aucune route de dépense (pool jamais entamé) ; Divine Smite totalement absent (pas de bonus de dégâts sur coup réussi, pas de décompte d'emplacement dédié) ; sorts de buff (Bless, Shield of Faith) non appliqués en effet de jeu. |
| **Clerc** | 105 (cantrips + niv1-9) | Channel Divinity (+ options de domaine), sorts de soin/buff variés | Le plus gros catalogue de sorts, emplacements 1-9 correctement générés ; sorts à dégâts (Guiding Bolt, etc.) intégralement résolus. | Aucune résolution de soin en code (tous les Cure Wounds/Mass Cure Wounds/Prayer of Healing dépendent du bon vouloir narratif du MJ IA) ; Channel Divinity jamais consommé ; conditions (Hold Person, Command) non posées ; cantrips buggés en combat (retombent sur l'arme). |
| **Occultiste (Warlock)** | 64 (cantrips + niv1-9 déclarés, mais niv6-9 injouables faute d'emplacement Pact Magic modélisé) | Pact Magic (repos court, bien reflété dans `restoredBy`), Invocations occultes, Mystic Arcanum | Seule classe où le repos court restaure les emplacements — logique correctement différenciée dans `resources.js`. | Mystic Arcanum totalement non câblé (aucun moyen de lancer un sort de niveau 6+) ; Invocations occultes absentes du modèle de données/jeu ; mêmes lacunes de soin/buff/cantrip que les autres classes lanceuses. |
| **Voleur (Rogue)** | 0 (pas de sous-classe Arcane Trickster dans le dataset) | Expertise, Sneak Attack, Thieves' Cant, Cunning Action, Evasion | Le moteur d'attaque à l'arme (jet + dégâts + critique) fonctionne pour un Voleur comme pour n'importe quelle classe non-lanceuse. | Sneak Attack (le plus emblématique) n'a aucun calcul de bonus de dégâts conditionnel malgré des données prêtes (`diceCount`/`diceValue` par niveau) ; Cunning Action et Evasion nécessiteraient une économie d'action et une gestion de sauvegarde de zone pour les joueurs, actuellement absentes du moteur de combat. |

### Constat transversal (honnête, sans enjoliver)

Le moteur numérique (`rules-engine.js`) est réellement solide pour ce qu'il couvre : jets d'attaque,
jets de sauvegarde, dégâts, initiative, CA, mort/agonie, XP/niveau — tout ça est du code testable, pas
du texte pour l'IA. Les emplacements de sorts sont le seul système de "ressource de classe" qui va
jusqu'au bout (définition → décompte → restauration au repos), et seulement pour les sorts à
**dégâts**. Tout le reste — Channel Divinity, Lay on Hands, Divine Smite, Invocations, Mystic Arcanum,
Sneak Attack, Cunning Action, Evasion, soins de sort, buffs/debuffs, conditions (`conditions.json` non
utilisé en logique), talents (`feats.json`, 12/12 avec `effect: null`) — est soit un maximum théorique
affiché sans jamais être dépensé, soit une simple entrée de catalogue laissée à l'appréciation
roleplay du MJ IA. Pour atteindre l'objectif "tous les sorts et capacités liés mécaniquement", le
travail restant n'est pas de la donnée à récupérer (elle est déjà là, RAW, dans `levels-*.json`) mais
du code de résolution à écrire : une route ou un chemin de dépense pour chaque ressource non-slot, un
calcul de bonus conditionnel pour Sneak Attack, une lecture de `heal_at_slot_level` pour les soins, et
une notion d'état/condition posée sur un participant (actuellement absente de `gameState.combat`) pour
que Hold Person, Command, Bless, etc. produisent un effet vérifiable plutôt qu'un texte.
