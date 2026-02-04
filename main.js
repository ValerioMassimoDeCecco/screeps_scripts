module.exports.loop = function () {
  // --- CONFIGURAZIONE ---
  var MAX_HARVESTERS = 1;
  var MAX_UPGRADERS = 1;
  var MAX_DISTANT_HARVESTERS = 1;
  var MAX_REFILLERS = 1;
  // Builder dinamico: sarà 1 se ci sono cantieri, 0 altrimenti
  var MAX_BUILDERS = 0;

  // --- HELPER FUNCTIONS ---

  // 1. Calcola il body migliore in base all'energia disponibile (Scaling granulare)
  function getBestBody(room, energyLimit) {
    var capacity = energyLimit || room.energyCapacityAvailable;
    // Assicuriamoci di avere almeno 300 (RCL 1) se stiamo usando la capacity massima
    // Se è un fallback (energyLimit specificato), usiamo quello che c'è
    if (!energyLimit && capacity < 300) capacity = 300;

    // Safety per fallback estremi: almeno 200 per [WORK, CARRY, MOVE]
    if (capacity < 200) capacity = 200;

    // Costruiamo il body pezzo per pezzo per usare tutta l'energia (anche quella delle estensioni)
    // Pattern Base: [WORK, CARRY, MOVE] = 200
    // Pattern Extra: [CARRY, MOVE] = 100, [WORK, MOVE] = 150

    var body = [];
    var cost = 0;

    // 1. Riempiamo con blocchi base [WORK, CARRY, MOVE]
    while (cost + 200 <= capacity && body.length + 3 <= 50) {
      body.push(WORK);
      body.push(CARRY);
      body.push(MOVE);
      cost += 200;
    }

    // 2. Usiamo il rimanente per potenziare PRIORITIZZANDO WORK e CARRY
    // Aggiungiamo WORK se possibile (100)
    while (cost + 100 <= capacity && body.length < 50) {
      body.push(WORK);
      cost += 100;
    }
    // Aggiungiamo CARRY se possibile (50)
    while (cost + 50 <= capacity && body.length < 50) {
      body.push(CARRY);
      cost += 50;
    }

    // Ordiniamo il body: WORK, CARRY, MOVE
    var workParts = body.filter((p) => p === WORK);
    var carryParts = body.filter((p) => p === CARRY);
    var moveParts = body.filter((p) => p === MOVE);

    return [...workParts, ...carryParts, ...moveParts];
  }

  // 2. Bunker Layout (Generato Dinamicamente)
  // Rimuoviamo il layout statico e usiamo un generatore basato su Flood Fill

  // --- ALGORITHMS: Distance Transform, Flood Fill, Min Cut ---

  // 1. Distance Transform: Trova la distanza dai muri per ogni tile
  function getDistanceTransform(room) {
    var terrain = room.getTerrain();
    var cm = new PathFinder.CostMatrix();

    // Pass 1: Init e Top-Left -> Bottom-Right
    for (var x = 0; x < 50; ++x) {
      for (var y = 0; y < 50; ++y) {
        if (terrain.get(x, y) === TERRAIN_MASK_WALL) {
          cm.set(x, y, 0);
        } else {
          cm.set(x, y, 255);
        }
      }
    }

    for (var x = 0; x < 50; ++x) {
      for (var y = 0; y < 50; ++y) {
        if (cm.get(x, y) === 0) continue;
        var min = 255;
        if (x > 0) min = Math.min(min, cm.get(x - 1, y));
        if (y > 0) min = Math.min(min, cm.get(x, y - 1));
        if (x > 0 && y > 0) min = Math.min(min, cm.get(x - 1, y - 1));
        if (x < 49 && y > 0) min = Math.min(min, cm.get(x + 1, y - 1));
        cm.set(x, y, min + 1);
      }
    }

    // Pass 2: Bottom-Right -> Top-Left
    for (var x = 49; x >= 0; --x) {
      for (var y = 49; y >= 0; --y) {
        if (cm.get(x, y) === 0) continue;
        var min = cm.get(x, y); // Start with current value
        if (x < 49) min = Math.min(min, cm.get(x + 1, y) + 1);
        if (y < 49) min = Math.min(min, cm.get(x, y + 1) + 1);
        if (x < 49 && y < 49) min = Math.min(min, cm.get(x + 1, y + 1) + 1);
        if (x > 0 && y < 49) min = Math.min(min, cm.get(x - 1, y + 1) + 1);
        cm.set(x, y, min);
      }
    }
    return cm;
  }

  // 2. Flood Fill: Verifica area raggiungibile (Visualizzazione/Check)
  function runFloodFill(room, startPos) {
    // Semplice BFS per visualizzare l'area
    var visited = new PathFinder.CostMatrix();
    var queue = [startPos];
    visited.set(startPos.x, startPos.y, 1);

    // Limita a 100 iterazioni per CPU
    var count = 0;
    while (queue.length > 0 && count < 100) {
      var pos = queue.shift();
      count++;
      room.visual.circle(pos.x, pos.y, {
        radius: 0.2,
        fill: "blue",
        opacity: 0.3,
      });

      var dirs = [
        [0, 1],
        [0, -1],
        [1, 0],
        [-1, 0],
      ];
      for (var d of dirs) {
        var nx = pos.x + d[0];
        var ny = pos.y + d[1];
        if (nx >= 0 && nx < 50 && ny >= 0 && ny < 50) {
          if (
            visited.get(nx, ny) === 0 &&
            room.getTerrain().get(nx, ny) !== TERRAIN_MASK_WALL
          ) {
            visited.set(nx, ny, 1);
            queue.push({ x: nx, y: ny });
          }
        }
      }
    }
  }

  // 3. Min Cut (Simplified): Trova posizione ottimale base
  function findBunkerAnchor(room) {
    console.log("Running Distance Transform to find Bunker Anchor...");
    var dt = getDistanceTransform(room);
    var maxDist = 0;
    var bestPos = null;

    // Trova il punto con distanza maggiore dai muri
    for (var x = 0; x < 50; ++x) {
      for (var y = 0; y < 50; ++y) {
        var dist = dt.get(x, y);
        if (dist > maxDist) {
          maxDist = dist;
          bestPos = new RoomPosition(x, y, room.name);
        }
      }
    }
    return bestPos;
  }

  // 4. Smart Mining: Trova source con slot liberi
  function getAvailableSource(creep) {
    var sources = creep.room.find(FIND_SOURCES_ACTIVE);

    // Filtra fonti che hanno slot liberi accessibili
    var available = sources.filter((source) => {
      var freeSpaceCount = 0;
      var terrain = creep.room.getTerrain();

      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue;
          var x = source.pos.x + dx;
          var y = source.pos.y + dy;

          if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;

          var creepsAtPos = creep.room.lookForAt(LOOK_CREEPS, x, y);
          if (
            creepsAtPos.length === 0 ||
            (creepsAtPos.length === 1 && creepsAtPos[0].id === creep.id)
          ) {
            freeSpaceCount++;
          }
        }
      }
      return freeSpaceCount > 0;
    });

    if (available.length > 0) {
      return creep.pos.findClosestByPath(available);
    } else {
      return creep.pos.findClosestByPath(sources);
    }
  }

  // 4b. Smart Withdraw: Trova container/storage con più energia (balance load)
  function getBestWithdrawTarget(creep) {
    var targets = creep.room.find(FIND_STRUCTURES, {
      filter: (s) =>
        (s.structureType == STRUCTURE_CONTAINER ||
          s.structureType == STRUCTURE_STORAGE) &&
        s.store[RESOURCE_ENERGY] > 0,
    });

    if (targets.length === 0) return null;

    // Ordina per punteggio: Energia / Distanza
    // Più energia = meglio. Più distanza = peggio.
    // Usiamo maxBy di lodash per trovare il migliore
    return _.max(targets, (t) => {
      var dist = creep.pos.getRangeTo(t);
      if (dist < 1) dist = 1; // Evita div/0
      // Formula: Energia * 2 / Distanza
      // Diamo peso all'energia per bilanciare i container
      return (t.store[RESOURCE_ENERGY] * 2) / dist;
    });
  }

  // 5. Dynamic Layout Generator (Flood Fill + Checkerboard + RCL 8 Full)
  function getDynamicLayout(room, anchor) {
    var layout = [];
    var visited = new PathFinder.CostMatrix();
    var terrain = room.getTerrain();

    // Helper: is valid structure spot? (Checkerboard: Sum of coords differs from Anchor)
    // Anchor (0,0) -> Road. (0,1) -> Structure.
    function isStructureSpot(x, y) {
      return (x + y) % 2 !== (anchor.x + anchor.y) % 2;
    }

    // Helper: Add to layout
    function add(x, y, type) {
      layout.push({ x: x, y: y, type: type });
      visited.set(x, y, 1);
    }

    // --- 0. RESERVE SPOTS (Avoid blocking critical areas) ---
    var reserved = new PathFinder.CostMatrix();
    function reserve(pos, range) {
      for (var dx = -range; dx <= range; dx++) {
        for (var dy = -range; dy <= range; dy++) {
          var rx = pos.x + dx;
          var ry = pos.y + dy;
          if (rx >= 0 && rx < 50 && ry >= 0 && ry < 50) {
            reserved.set(rx, ry, 1);
          }
        }
      }
    }

    // Reserve around Sources (keep mining spots open)
    var sources = room.find(FIND_SOURCES);
    for (var s of sources) reserve(s.pos, 1);

    // Reserve around Controller (keep upgrade spots open)
    if (room.controller) reserve(room.controller.pos, 2);

    // Reserve around Minerals
    var minerals = room.find(FIND_MINERALS);
    for (var m of minerals) reserve(m.pos, 1);

    // Reserve around Anchor (Spawn protection) - Leave 1 tile border
    reserve(anchor, 1);

    visited.set(anchor.x, anchor.y, 1); // Anchor is Road/Center

    // --- 1. REMOTE STRUCTURES (Fixed Locations) ---

    // Extractor (Mineral)
    var minerals = room.find(FIND_MINERALS);
    if (minerals.length > 0) {
      add(minerals[0].pos.x, minerals[0].pos.y, STRUCTURE_EXTRACTOR);
    }

    // Links (Sources & Controller) - Will consume from the 6 available Links
    var linkCount = 0;
    var maxLinks = 6;

    // Bunker Link (Central) - Will be placed by BFS as high priority
    var bunkerLinkNeeded = true;

    // Controller Link
    if (room.controller) {
      var area = room.lookForAtArea(
        LOOK_TERRAIN,
        room.controller.pos.y - 2,
        room.controller.pos.x - 2,
        room.controller.pos.y + 2,
        room.controller.pos.x + 2,
        true,
      );
      // Find closest valid spot range 2
      // Simplified: use PathFinder or just scan 5x5
      // We just need a valid position.
      var target = room.controller.pos;
      var bestPos = null;
      for (var dx = -2; dx <= 2; dx++) {
        for (var dy = -2; dy <= 2; dy++) {
          if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue; // Range >= 2 to avoid blocking upgrade spots
          var lx = target.x + dx;
          var ly = target.y + dy;
          if (lx < 2 || lx > 47 || ly < 2 || ly > 47) continue;
          if (
            terrain.get(lx, ly) !== TERRAIN_MASK_WALL &&
            visited.get(lx, ly) === 0
          ) {
            bestPos = { x: lx, y: ly };
            break;
          }
        }
        if (bestPos) break;
      }
      if (bestPos) {
        add(bestPos.x, bestPos.y, STRUCTURE_LINK);
        linkCount++;
      }
    }

    // Source Links
    var sources = room.find(FIND_SOURCES);
    for (var s of sources) {
      if (linkCount >= maxLinks - 1) break; // Reserve 1 for Bunker
      var target = s.pos;
      var bestPos = null;
      for (var dx = -2; dx <= 2; dx++) {
        for (var dy = -2; dy <= 2; dy++) {
          var lx = target.x + dx;
          var ly = target.y + dy;
          if (lx < 2 || lx > 47 || ly < 2 || ly > 47) continue;
          if (
            terrain.get(lx, ly) !== TERRAIN_MASK_WALL &&
            visited.get(lx, ly) === 0
          ) {
            // Verify not too close to source (keep mining spots open)
            if (target.getRangeTo(lx, ly) === 2) {
              bestPos = { x: lx, y: ly };
              break;
            }
          }
        }
        if (bestPos) break;
      }
      if (bestPos) {
        add(bestPos.x, bestPos.y, STRUCTURE_LINK);
        linkCount++;
      }
    }

    // --- 2. BUNKER STRUCTURES LIST ---
    // Priority Queue of structures to place in the bunker
    var bunkerStructures = [];

    // 3 Spawns
    bunkerStructures.push(STRUCTURE_SPAWN);
    bunkerStructures.push(STRUCTURE_SPAWN);
    bunkerStructures.push(STRUCTURE_SPAWN);

    // 1 Storage, 1 Terminal
    bunkerStructures.push(STRUCTURE_STORAGE);
    bunkerStructures.push(STRUCTURE_TERMINAL);

    // 1 Bunker Link (if available)
    if (linkCount < maxLinks) {
      bunkerStructures.push(STRUCTURE_LINK);
      linkCount++;
    }

    // 6 Towers
    for (var i = 0; i < 6; i++) bunkerStructures.push(STRUCTURE_TOWER);

    // Unique structures
    bunkerStructures.push(STRUCTURE_FACTORY);
    bunkerStructures.push(STRUCTURE_NUKER);
    bunkerStructures.push(STRUCTURE_POWER_SPAWN);
    bunkerStructures.push(STRUCTURE_OBSERVER);

    // 60 Extensions
    for (var i = 0; i < 60; i++) bunkerStructures.push(STRUCTURE_EXTENSION);

    // 10 Labs - Try to place as a block first
    var labsPlaced = false;
    var labOffsets = [
      { dx: 2, dy: 3 },
      { dx: 3, dy: 2 },
      { dx: 1, dy: 4 },
      { dx: 4, dy: 1 },
      { dx: 3, dy: 4 },
      { dx: 4, dy: 3 },
      { dx: 2, dy: 5 },
      { dx: 5, dy: 2 },
      { dx: 5, dy: 4 },
      { dx: 4, dy: 5 },
    ];

    // Try to place Lab Stamp in +X/+Y quadrant
    var canFitLabs = true;
    for (var o of labOffsets) {
      var lx = anchor.x + o.dx;
      var ly = anchor.y + o.dy;
      if (
        lx > 47 ||
        ly > 47 ||
        terrain.get(lx, ly) === TERRAIN_MASK_WALL ||
        visited.get(lx, ly) === 1
      ) {
        canFitLabs = false;
        break;
      }
    }

    if (canFitLabs) {
      for (var o of labOffsets) {
        add(anchor.x + o.dx, anchor.y + o.dy, STRUCTURE_LAB);
      }
      labsPlaced = true;
    } else {
      // Fallback: Add 10 Labs to the general queue (high priority)
      for (var i = 0; i < 10; i++) bunkerStructures.unshift(STRUCTURE_LAB);
    }

    // --- 3. FLOOD FILL PLACEMENT ---
    var queue = [{ x: anchor.x, y: anchor.y, dist: 0 }];

    // Sort Queue Logic? No, standard BFS is fine for "closest first".
    // We just pop from `bunkerStructures` as we find valid spots.

    while (queue.length > 0 && bunkerStructures.length > 0) {
      var node = queue.shift();

      // Check neighbors for BFS
      var dirs = [
        [0, 1],
        [0, -1],
        [1, 0],
        [-1, 0],
      ];
      for (var d of dirs) {
        var nx = node.x + d[0];
        var ny = node.y + d[1];

        if (nx > 2 && nx < 48 && ny > 2 && ny < 48) {
          if (visited.get(nx, ny) === 0) {
            var t = terrain.get(nx, ny);
            if (t !== TERRAIN_MASK_WALL) {
              visited.set(nx, ny, 1); // Mark visited immediately to avoid dupes in queue
              queue.push({ x: nx, y: ny, dist: node.dist + 1 });

              // Logic: Is this a road or structure spot?
              if (isStructureSpot(nx, ny) && reserved.get(nx, ny) === 0) {
                // Place next structure
                var type = bunkerStructures.shift();
                layout.push({ x: nx, y: ny, type: type });

                if (bunkerStructures.length === 0) break;
              }
            }
          }
        }
      }
    }

    return layout;
  }

  // 6. Visualization Dashboard
  function drawRoomVisuals(room) {
    // A. Stats Dashboard
    var vis = room.visual;
    var x = 1;
    var y = 1;

    // Box Sfondo
    vis.rect(x - 0.5, y - 0.5, 11, 5.5, { fill: "#000000", opacity: 0.5 });

    // RCL Progress Bar
    var rcl = room.controller.level;
    var progress = room.controller.progress;
    var total = room.controller.progressTotal;
    var percent = total > 0 ? Math.round((progress / total) * 100) : 100;

    vis.text(`RCL ${rcl}: ${percent}%`, x, y, {
      align: "left",
      color: "#ffffff",
      font: 0.8,
    });
    vis.rect(x, y + 0.5, 10, 0.5, { fill: "#555555" });
    vis.rect(x, y + 0.5, 10 * (progress / total), 0.5, { fill: "#00ff00" });

    // Energy Info
    y += 2;
    var energy = room.energyAvailable;
    var energyCap = room.energyCapacityAvailable;
    vis.text(`Energy: ${energy} / ${energyCap}`, x, y, {
      align: "left",
      color: "#ffff00",
      font: 0.8,
    });

    // Bucket & CPU
    y += 1;
    vis.text(`Bucket: ${Game.cpu.bucket}`, x, y, {
      align: "left",
      color: "#aaaaaa",
      font: 0.8,
    });

    // Creep Counts
    y += 1;
    var creeps = _.filter(Game.creeps, (c) => c.room.name === room.name);
    vis.text(`Creeps: ${creeps.length}`, x, y, {
      align: "left",
      color: "#ffffff",
      font: 0.8,
    });

    // B. Bunker Project Visualization
    if (room.memory.bunkerAnchor) {
      var anchor = new RoomPosition(
        room.memory.bunkerAnchor.x,
        room.memory.bunkerAnchor.y,
        room.name,
      );

      // Cache Layout (Global Heap) per risparmiare CPU
      if (
        !global.layoutCache ||
        global.layoutCache.roomName !== room.name ||
        Game.time > global.layoutCache.time + 100
      ) {
        global.layoutCache = {
          roomName: room.name,
          time: Game.time,
          layout: getDynamicLayout(room, anchor), // Genera layout completo RCL 8
        };
      }

      var layout = global.layoutCache.layout;

      // Mappa colori per tipo struttura
      var structureColors = {
        [STRUCTURE_EXTENSION]: "#ffff00", // Giallo
        [STRUCTURE_TOWER]: "#ff0000", // Rosso
        [STRUCTURE_SPAWN]: "#00ffff", // Ciano
        [STRUCTURE_STORAGE]: "#00ff00", // Verde
        [STRUCTURE_TERMINAL]: "#ffffff", // Bianco
        [STRUCTURE_LAB]: "#ff00ff", // Magenta
        [STRUCTURE_NUKER]: "#ffaa00", // Arancio
        [STRUCTURE_OBSERVER]: "#aaaaaa", // Grigio
        [STRUCTURE_POWER_SPAWN]: "#aa0000", // Rosso scuro
      };

      for (var item of layout) {
        var color = structureColors[item.type] || "#ffffff";

        // Disegna Ghost (Trasparente)
        vis.circle(item.x, item.y, {
          radius: 0.35,
          fill: color,
          opacity: 0.2,
          stroke: color,
          strokeWidth: 0.05,
        });
      }

      // Evidenzia Anchor
      vis.circle(anchor.x, anchor.y, {
        radius: 0.5,
        fill: "#00ff00",
        opacity: 0.9,
      });

      // --- LEGENDA ---
      var lx = 1;
      var ly = 6;

      vis.text("--- BUNKER LEGEND ---", lx, ly, {
        align: "left",
        color: "#ffffff",
        font: 0.7,
      });
      ly += 1;

      var legendItems = [
        { type: "Extension", color: structureColors[STRUCTURE_EXTENSION] },
        { type: "Tower", color: structureColors[STRUCTURE_TOWER] },
        { type: "Spawn", color: structureColors[STRUCTURE_SPAWN] },
        { type: "Storage", color: structureColors[STRUCTURE_STORAGE] },
        { type: "Terminal", color: structureColors[STRUCTURE_TERMINAL] },
        { type: "Lab", color: structureColors[STRUCTURE_LAB] },
        { type: "Nuker", color: structureColors[STRUCTURE_NUKER] },
        { type: "Observer", color: structureColors[STRUCTURE_OBSERVER] },
        { type: "PowerSpawn", color: structureColors[STRUCTURE_POWER_SPAWN] },
        { type: "Link", color: "#ffffff" }, // Placeholder, usually white or custom
        { type: "Factory", color: "#ffffff" },
      ];

      for (var lItem of legendItems) {
        vis.circle(lx + 0.5, ly - 0.2, {
          radius: 0.3,
          fill: lItem.color,
          opacity: 0.8,
        });
        vis.text(lItem.type, lx + 1.2, ly, {
          align: "left",
          color: "#ffffff",
          font: 0.6,
        });
        ly += 0.8;
      }
    }
  }

  // 3. Gestore Costruzione Automatica
  function runAutoBaseBuilding(room, spawn) {
    // Esegui solo ogni 100 tick per risparmiare CPU
    if (Game.time % 100 !== 0) return;

    // Inizializza Anchor se non c'è o se è diverso dallo spawn
    if (
      spawn &&
      (!room.memory.bunkerAnchor ||
        room.memory.bunkerAnchor.x !== spawn.pos.x ||
        room.memory.bunkerAnchor.y !== spawn.pos.y)
    ) {
      room.memory.bunkerAnchor = spawn.pos;
      console.log(
        `Bunker Anchor aligned to Spawn at ${spawn.pos.x},${spawn.pos.y}`,
      );
    } else if (!room.memory.bunkerAnchor) {
      var anchor = findBunkerAnchor(room);
      if (anchor) {
        room.memory.bunkerAnchor = anchor;
        console.log(`Bunker Anchor set at ${anchor.x},${anchor.y}`);
      } else {
        // Fallback allo spawn se fallisce
        room.memory.bunkerAnchor = spawn.pos;
      }
    }

    // Recupera Anchor dalla memoria (ricostruisci oggetto RoomPosition)
    var savedAnchor = room.memory.bunkerAnchor;
    var anchorPos = new RoomPosition(
      savedAnchor.x,
      savedAnchor.y,
      savedAnchor.roomName,
    );

    // Visualizza Anchor
    room.visual.circle(anchorPos.x, anchorPos.y, {
      radius: 0.5,
      fill: "green",
      opacity: 0.8,
    });

    // Genera layout dinamico (Full RCL 8)
    var fullLayout = getDynamicLayout(room, anchorPos);

    // Filtra in base a RCL corrente
    var rcl = room.controller.level;
    var maxExt = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][rcl];
    var maxTower = CONTROLLER_STRUCTURES[STRUCTURE_TOWER][rcl];

    var extCount = 0;
    var towerCount = 0;

    var buildPlan = [];

    // Filtra strutture pianificate rispettando i limiti RCL
    for (var item of fullLayout) {
      if (item.type === STRUCTURE_EXTENSION && extCount < maxExt) {
        buildPlan.push(item);
        extCount++;
      } else if (item.type === STRUCTURE_TOWER && towerCount < maxTower) {
        buildPlan.push(item);
        towerCount++;
      }
    }

    var sites = room.find(FIND_CONSTRUCTION_SITES);
    if (sites.length > 3) return; // Limite cantieri attivi

    for (var item of buildPlan) {
      var pos = new RoomPosition(item.x, item.y, room.name);
      var structures = pos.lookFor(LOOK_STRUCTURES);
      var sitesAtPos = pos.lookFor(LOOK_CONSTRUCTION_SITES);

      if (structures.length === 0 && sitesAtPos.length === 0) {
        pos.createConstructionSite(item.type);
      }
    }
  }

  // ----------------------

  // 1. Pulizia della memoria
  for (var name in Memory.creeps) {
    if (!Game.creeps[name]) {
      delete Memory.creeps[name];
      console.log("Clearing non-existing creep memory:", name);
    }
  }

  // --- RUOLI ---

  // 1. HARVESTER (Base)
  var roleHarvester = {
    run: function (creep) {
      if (creep.memory.working && creep.store[RESOURCE_ENERGY] == 0) {
        creep.memory.working = false;
        creep.say("🔄 harvest");
      }
      if (!creep.memory.working && creep.store.getFreeCapacity() == 0) {
        creep.memory.working = true;
        creep.say("sto a lavoraa");
      }

      if (creep.memory.working) {
        var targets = creep.room.find(FIND_STRUCTURES, {
          filter: (structure) => {
            return (
              (structure.structureType == STRUCTURE_EXTENSION ||
                structure.structureType == STRUCTURE_SPAWN) &&
              structure.store.getFreeCapacity(RESOURCE_ENERGY) > 0
            );
          },
        });
        if (targets.length > 0) {
          if (creep.transfer(targets[0], RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.moveTo(targets[0], {
              visualizePathStyle: { stroke: "#ffffff" },
            });
          }
        } else {
          if (
            creep.upgradeController(creep.room.controller) == ERR_NOT_IN_RANGE
          ) {
            creep.moveTo(creep.room.controller, {
              visualizePathStyle: { stroke: "#ffffff" },
            });
          }
        }
      } else {
        // 1. Cerca Container/Storage con energia
        var containers = creep.room.find(FIND_STRUCTURES, {
          filter: (s) =>
            (s.structureType == STRUCTURE_CONTAINER ||
              s.structureType == STRUCTURE_STORAGE) &&
            s.store[RESOURCE_ENERGY] > 0,
        });

        if (containers.length > 0) {
          var target = creep.pos.findClosestByPath(containers);
          if (creep.withdraw(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.moveTo(target, { visualizePathStyle: { stroke: "#ffaa00" } });
          }
        } else {
          // 2. Fallback: mina
          var source = getAvailableSource(creep);
          if (source) {
            if (creep.harvest(source) == ERR_NOT_IN_RANGE) {
              creep.moveTo(source, {
                visualizePathStyle: { stroke: "#ffaa00" },
              });
            }
          }
        }
      }
    },
  };

  // 2. UPGRADER
  var roleUpgrader = {
    run: function (creep) {
      if (creep.memory.upgrading && creep.store[RESOURCE_ENERGY] == 0) {
        creep.memory.upgrading = false;
        creep.say("🔄 harvest");
      }
      if (!creep.memory.upgrading && creep.store.getFreeCapacity() == 0) {
        creep.memory.upgrading = true;
        creep.say("sto a upgradaaa");
      }

      if (creep.memory.upgrading) {
        if (
          creep.upgradeController(creep.room.controller) == ERR_NOT_IN_RANGE
        ) {
          creep.moveTo(creep.room.controller, {
            visualizePathStyle: { stroke: "#ffffff" },
          });
        }
      } else {
        // 1. Cerca Container/Storage con energia
        var target = getBestWithdrawTarget(creep);

        if (target) {
          if (creep.withdraw(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.moveTo(target, { visualizePathStyle: { stroke: "#ffaa00" } });
          }
        } else {
          // 2. Fallback: mina
          var source = getAvailableSource(creep);
          if (source) {
            if (creep.harvest(source) == ERR_NOT_IN_RANGE) {
              creep.moveTo(source, {
                visualizePathStyle: { stroke: "#ffaa00" },
              });
            }
          }
        }
      }
    },
  };

  // 3. DISTANT HARVESTER (Miner/Builder)
  var roleDistantHarvester = {
    run: function (creep) {
      if (creep.memory.working && creep.store[RESOURCE_ENERGY] == 0) {
        creep.memory.working = false;
        creep.say("🔄 harvest");
      }
      if (!creep.memory.working && creep.store.getFreeCapacity() == 0) {
        creep.memory.working = true;
        creep.say("sto a lavoraa");
      }

      // Usa una flag chiamata 'harvestFlag' per marcare la stanza/zona target
      var targetFlag = Game.flags["harvestFlag"];

      // Se c'è la flag e non siamo nella stanza giusta, andiamo là
      if (targetFlag && creep.room.name !== targetFlag.pos.roomName) {
        creep.moveTo(targetFlag, { visualizePathStyle: { stroke: "#ffaa00" } });
        return;
      }

      // Trova la source (Persistente)
      var source = null;

      // 0. Safety Check: Abbandona fonte se rischiosa
      if (creep.memory.targetSourceId) {
        var currentSource = Game.getObjectById(creep.memory.targetSourceId);
        if (currentSource) {
          var hostiles = currentSource.pos.findInRange(FIND_HOSTILE_CREEPS, 5);
          if (hostiles.length > 0) {
            console.log(
              `${creep.name} abandoning risky source ${currentSource.id}`,
            );
            delete creep.memory.targetSourceId;
            creep.say("PERICOLO!");
          }
        }
      }

      // Se non ho un target in memoria, lo scelgo ora e lo salvo
      if (!creep.memory.targetSourceId) {
        var sources = creep.room.find(FIND_SOURCES);

        // Filtra solo fonti sicure (senza nemici in range 5)
        var safeSources = sources.filter(
          (s) => s.pos.findInRange(FIND_HOSTILE_CREEPS, 5).length === 0,
        );

        if (safeSources.length > 0) {
          sources = safeSources;
        } else {
          sources = []; // Nessuna fonte sicura
          creep.say("NE SAFE NULLA");
        }

        if (sources.length > 0) {
          // 1. Ordina fonti per preferenza (vicinanza a spawn o creep)
          if (
            Game.spawns["Spawn1"] &&
            Game.spawns["Spawn1"].room.name == creep.room.name
          ) {
            sources = _.sortBy(sources, (s) =>
              s.pos.getRangeTo(Game.spawns["Spawn1"]),
            );
          } else {
            sources = _.sortBy(sources, (s) => s.pos.getRangeTo(creep));
          }

          // 2. Cerca la prima fonte libera (0 creep assegnati)
          var chosenSource = null;
          for (var s of sources) {
            var count = _.filter(
              Game.creeps,
              (c) =>
                c.memory.role == "distantHarvester" &&
                c.memory.targetSourceId == s.id,
            ).length;
            if (count == 0) {
              chosenSource = s;
              break;
            }
          }

          // 3. Se tutte occupate (tra quelle sicure), distribuisci equamente
          if (!chosenSource && sources.length > 0) {
            chosenSource = _.min(
              sources,
              (s) =>
                _.filter(
                  Game.creeps,
                  (c) =>
                    c.memory.role == "distantHarvester" &&
                    c.memory.targetSourceId == s.id,
                ).length,
            );
          }

          if (chosenSource) {
            creep.memory.targetSourceId = chosenSource.id;
            console.log(
              `${creep.name} assigned to safe source ${chosenSource.id}`,
            );
          }
        }
      }

      // Recupera oggetto Source dall'ID salvato
      if (creep.memory.targetSourceId) {
        source = Game.getObjectById(creep.memory.targetSourceId);
      }

      if (source) {
        // Cerca container vicino alla fonte
        var containers = source.pos.findInRange(FIND_STRUCTURES, 1, {
          filter: (s) => s.structureType === STRUCTURE_CONTAINER,
        });

        if (containers.length === 0) {
          // Se non c'è container, controlla se c'è un cantiere
          var constructionSites = source.pos.findInRange(
            FIND_CONSTRUCTION_SITES,
            1,
            {
              filter: (s) => s.structureType === STRUCTURE_CONTAINER,
            },
          );

          if (constructionSites.length === 0) {
            // Cerca un posto libero attorno alla source
            var positions = [
              { x: source.pos.x - 1, y: source.pos.y },
              { x: source.pos.x + 1, y: source.pos.y },
              { x: source.pos.x, y: source.pos.y - 1 },
              { x: source.pos.x, y: source.pos.y + 1 },
              { x: source.pos.x - 1, y: source.pos.y - 1 },
              { x: source.pos.x + 1, y: source.pos.y + 1 },
              { x: source.pos.x - 1, y: source.pos.y + 1 },
              { x: source.pos.x + 1, y: source.pos.y - 1 },
            ];

            for (var pos of positions) {
              var terrain = creep.room.getTerrain().get(pos.x, pos.y);
              if (terrain !== TERRAIN_MASK_WALL) {
                creep.room.createConstructionSite(
                  pos.x,
                  pos.y,
                  STRUCTURE_CONTAINER,
                );
                console.log(
                  `${creep.name} created container site at ${pos.x},${pos.y}`,
                );
                break; // Creane solo uno!
              }
            }
          } else {
            // Costruisci il container
            if (!creep.memory.working) {
              if (creep.harvest(source) === ERR_NOT_IN_RANGE) {
                creep.moveTo(source, {
                  visualizePathStyle: { stroke: "#ffaa00" },
                });
              }
            } else {
              if (creep.build(constructionSites[0]) === ERR_NOT_IN_RANGE) {
                creep.moveTo(constructionSites[0], {
                  visualizePathStyle: { stroke: "#ffffff" },
                });
              }
            }
          }
        } else {
          // Se c'è container, mina e ripara/riempi
          var container = containers[0];

          // Se sono sopra il container, mina e basta (il drop va nel container)
          if (creep.pos.isEqualTo(container.pos)) {
            creep.harvest(source);
          } else {
            // Vai sopra il container
            creep.moveTo(container, {
              visualizePathStyle: { stroke: "#ffaa00" },
            });
          }

          // Logica di riparazione opzionale (se ha energia e non sta minando attivamente per riempirlo)
          if (
            creep.store[RESOURCE_ENERGY] > 0 &&
            container.hits < container.hitsMax
          ) {
            creep.repair(container);
          }
        }
      }
    },
  };

  // 4. REFILLER (Hauler)
  var roleRefiller = {
    run: function (creep) {
      if (creep.store[RESOURCE_ENERGY] == 0) {
        // Cerca container con energia (balance load)
        var target = getBestWithdrawTarget(creep);

        if (target) {
          if (creep.withdraw(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.moveTo(target, { visualizePathStyle: { stroke: "#ffaa00" } });
          }
        } else {
          // Fallback: se non ci sono container, magari raccogli da terra o aiuta harvester?
          // Per ora sta fermo o va alla flag di attesa
          creep.say("NCE ENERGY");
        }
      } else {
        // Riempie Spawn ed Estensioni
        var targets = creep.room.find(FIND_STRUCTURES, {
          filter: (structure) => {
            return (
              (structure.structureType == STRUCTURE_EXTENSION ||
                structure.structureType == STRUCTURE_SPAWN) &&
              structure.store.getFreeCapacity(RESOURCE_ENERGY) > 0
            );
          },
        });

        if (targets.length > 0) {
          var target = creep.pos.findClosestByPath(targets);
          if (creep.transfer(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.moveTo(target, { visualizePathStyle: { stroke: "#ffffff" } });
          }
        } else {
          // Se tutto pieno, porta a Tower o Storage
          var secondaryTargets = creep.room.find(FIND_STRUCTURES, {
            filter: (structure) => {
              return (
                (structure.structureType == STRUCTURE_TOWER &&
                  structure.store.getFreeCapacity(RESOURCE_ENERGY) > 0) ||
                (structure.structureType == STRUCTURE_STORAGE &&
                  structure.store.getFreeCapacity(RESOURCE_ENERGY) > 0)
              );
            },
          });
          if (secondaryTargets.length > 0) {
            var target = creep.pos.findClosestByPath(secondaryTargets);
            if (creep.transfer(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
              creep.moveTo(target, {
                visualizePathStyle: { stroke: "#ffffff" },
              });
            }
          } else {
            creep.say("SO PIENO");
          }
        }
      }
    },
  };

  // 5. BUILDER (Costruttore Base)
  var roleBuilder = {
    run: function (creep) {
      if (creep.memory.building && creep.store[RESOURCE_ENERGY] == 0) {
        creep.memory.building = false;
        creep.say("🔄 harvest");
      }
      if (!creep.memory.building && creep.store.getFreeCapacity() == 0) {
        creep.memory.building = true;
        creep.say("sto a lavora");
      }

      if (creep.memory.building) {
        var targets = creep.room.find(FIND_CONSTRUCTION_SITES);
        if (targets.length) {
          if (creep.build(targets[0]) == ERR_NOT_IN_RANGE) {
            creep.moveTo(targets[0], {
              visualizePathStyle: { stroke: "#ffffff" },
            });
          }
        } else {
          // Se non c'è nulla da costruire, ripara o upgrada
          if (
            creep.upgradeController(creep.room.controller) == ERR_NOT_IN_RANGE
          ) {
            creep.moveTo(creep.room.controller);
          }
        }
      } else {
        // Preleva da Storage o Container (balance load)
        var target = getBestWithdrawTarget(creep);
        if (target) {
          if (creep.withdraw(target, RESOURCE_ENERGY) == ERR_NOT_IN_RANGE) {
            creep.moveTo(target, { visualizePathStyle: { stroke: "#ffaa00" } });
          }
        } else {
          // Fallback: mina
          var source = getAvailableSource(creep);
          if (source) {
            if (creep.harvest(source) == ERR_NOT_IN_RANGE) {
              creep.moveTo(source, {
                visualizePathStyle: { stroke: "#ffaa00" },
              });
            }
          }
        }
      }
    },
  };

  // --- SPAWNING LOGIC ---

  var harvesters = _.filter(Game.creeps, (c) => c.memory.role == "harvester");
  var upgraders = _.filter(Game.creeps, (c) => c.memory.role == "upgrader");
  var distantHarvesters = _.filter(
    Game.creeps,
    (c) => c.memory.role == "distantHarvester",
  );
  var refillers = _.filter(Game.creeps, (c) => c.memory.role == "refiller");
  var builders = _.filter(Game.creeps, (c) => c.memory.role == "builder");

  var spawn = Game.spawns["Spawn1"];

  // LOGICA BASE BUILDING (Trigger)
  // Se ci sono distant harvester e refiller, attiva la strategia bunker
  if (spawn && distantHarvesters.length > 0 && refillers.length > 0) {
    runAutoBaseBuilding(spawn.room, spawn);
  }

  // Gestione Builder: se ci sono cantieri, ne vogliamo almeno 1
  var constructionSites = spawn ? spawn.room.find(FIND_CONSTRUCTION_SITES) : [];
  if (constructionSites.length > 0) {
    MAX_BUILDERS = 1;
  } else {
    MAX_BUILDERS = 0;
  }

  // VISUALS
  if (spawn) {
    drawRoomVisuals(spawn.room);
  }

  console.log(
    `H:${harvesters.length} U:${upgraders.length} DH:${distantHarvesters.length} R:${refillers.length} B:${builders.length}`,
  );

  if (spawn && !spawn.spawning) {
    // Calcola body dinamico
    var currentBody = getBestBody(spawn.room);

    // One-Time Signer Logic
    if (!spawn.room.memory.signed) {
      // Spawn special signer creep if not exists
      var signers = _.filter(Game.creeps, (c) => c.memory.role == "signer");
      if (signers.length == 0) {
        spawn.spawnCreep([MOVE], "Signer" + Game.time, {
          memory: { role: "signer" },
        });
      }
    }

    var roleToSpawn = null;
    var currentCount = 0;

    if (harvesters.length < MAX_HARVESTERS) {
      roleToSpawn = "harvester";
      currentCount = harvesters.length;
    } else if (upgraders.length < MAX_UPGRADERS) {
      roleToSpawn = "upgrader";
      currentCount = upgraders.length;
    } else if (distantHarvesters.length < MAX_DISTANT_HARVESTERS) {
      roleToSpawn = "distantHarvester";
      currentCount = distantHarvesters.length;
    } else if (refillers.length < MAX_REFILLERS) {
      roleToSpawn = "refiller";
      currentCount = refillers.length;
    } else if (builders.length < MAX_BUILDERS) {
      roleToSpawn = "builder";
      currentCount = builders.length;
    }

    if (roleToSpawn) {
      var name =
        roleToSpawn.charAt(0).toUpperCase() + roleToSpawn.slice(1) + Game.time;
      var result = spawn.spawnCreep(currentBody, name, {
        memory: { role: roleToSpawn },
      });

      // FALLBACK: Se non abbiamo energia per il body ideale e siamo a 0 creep di questo ruolo,
      // spawniamo con l'energia attuale per evitare stalli
      if (result == ERR_NOT_ENOUGH_ENERGY && currentCount == 0) {
        var fallbackBody = getBestBody(spawn.room, spawn.room.energyAvailable);
        // Assicuriamoci che il body sia valido (almeno 200 energy = [WORK, CARRY, MOVE])
        if (spawn.room.energyAvailable >= 200) {
          console.log(
            `⚠️ EMERGENCY SPAWN: ${roleToSpawn} with ${spawn.room.energyAvailable} energy`,
          );
          spawn.spawnCreep(fallbackBody, name, {
            memory: { role: roleToSpawn },
          });
        }
      }
    }
  }

  if (spawn.spawning) {
    var spawningCreep = Game.creeps[spawn.spawning.name];
    spawn.room.visual.text(
      "🛠️" + spawningCreep.memory.role,
      spawn.pos.x + 1,
      spawn.pos.y,
      { align: "left", opacity: 0.8 },
    );
  }

  // --- EXECUTION ---
  // --- TOWER LOGIC ---
  if (spawn) {
    var towers = spawn.room.find(FIND_MY_STRUCTURES, {
      filter: { structureType: STRUCTURE_TOWER },
    });

    for (var tower of towers) {
      // 1. ATTACK (High Priority)
      var closestHostile = tower.pos.findClosestByRange(FIND_HOSTILE_CREEPS);
      if (closestHostile) {
        tower.attack(closestHostile);
        continue;
      }

      // 2. HEAL (Medium Priority)
      var damagedCreep = tower.pos.findClosestByRange(FIND_MY_CREEPS, {
        filter: (c) => c.hits < c.hitsMax,
      });
      if (damagedCreep) {
        tower.heal(damagedCreep);
        continue;
      }

      // 3. REPAIR (Low Priority - solo se abbiamo energia > 50%)
      if (
        tower.store.getUsedCapacity(RESOURCE_ENERGY) >
        tower.store.getCapacity(RESOURCE_ENERGY) * 0.5
      ) {
        // Priorità 1: Strutture critiche (Container, Roads) che stanno morendo
        var criticalStructure = tower.pos.findClosestByRange(FIND_STRUCTURES, {
          filter: (s) =>
            (s.structureType == STRUCTURE_CONTAINER ||
              s.structureType == STRUCTURE_ROAD) &&
            s.hits < s.hitsMax * 0.2, // Ripara solo se sotto il 20%
        });

        if (criticalStructure) {
          tower.repair(criticalStructure);
          continue;
        }

        // Priorità 2: Ramparts e Walls (fino a 10k hits per ora)
        var rampartOrWall = tower.pos.findClosestByRange(FIND_STRUCTURES, {
          filter: (s) =>
            (s.structureType == STRUCTURE_RAMPART ||
              s.structureType == STRUCTURE_WALL) &&
            s.hits < 10000,
        });

        if (rampartOrWall) {
          tower.repair(rampartOrWall);
          continue;
        }

        // Priorità 3: Altre strutture danneggiate (Roads, Containers sopra il 20%)
        var otherDamaged = tower.pos.findClosestByRange(FIND_STRUCTURES, {
          filter: (s) =>
            s.structureType != STRUCTURE_WALL &&
            s.structureType != STRUCTURE_RAMPART &&
            s.hits < s.hitsMax,
        });
        if (otherDamaged) {
          tower.repair(otherDamaged);
        }
      }
    }
  }

  for (var name in Game.creeps) {
    var creep = Game.creeps[name];
    if (creep.memory.role == "harvester") roleHarvester.run(creep);
    if (creep.memory.role == "upgrader") roleUpgrader.run(creep);
    if (creep.memory.role == "distantHarvester")
      roleDistantHarvester.run(creep);
    if (creep.memory.role == "refiller") roleRefiller.run(creep);
    if (creep.memory.role == "builder") roleBuilder.run(creep);

    // Signer Logic
    if (creep.memory.role == "signer") {
      if (creep.room.controller) {
        if (
          creep.signController(
            creep.room.controller,
            "fermi alliance sector, room reserved",
          ) == ERR_NOT_IN_RANGE
        ) {
          creep.moveTo(creep.room.controller);
        } else {
          // Done
          creep.room.memory.signed = true;
          creep.suicide();
        }
      }
    }
  }
};
