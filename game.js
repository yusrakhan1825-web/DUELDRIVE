import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

import {
  getAuth,
  signInAnonymously
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

import {
  getDatabase,
  ref,
  set,
  get,
  update,
  onValue,
  onDisconnect,
  runTransaction,
  remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

// FIREBASE
const firebaseConfig = {
  apiKey: "AIzaSyA3B8WRmqYqcXIX_fB6WaS-2MIpw_hopxU",
  authDomain: "duel-drive.firebaseapp.com",
  databaseURL: "https://duel-drive-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "duel-drive",
  storageBucket: "duel-drive.firebasestorage.app",
  messagingSenderId: "511169226839",
  appId: "1:511169226839:web:d13507df7ece223f981b12"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

const $ = id => document.getElementById(id);

// GAME SETTINGS
const RACE_LENGTH = 220;
const PROGRESS_DISTANCE = 8500;
const ROAD_LIMIT = 5.1;
const COLLISION_DISTANCE = 3.9;
const COLLISION_WIDTH = 2.6;

// STATE
let uid = null;
let room = null;
let host = false;
let roomData = {};

let roomUnsubscribe = null;
let playersUnsubscribe = null;

let scene = null;
let camera = null;
let renderer = null;

let cars = {};
let scenery = [];
let roadMarks = [];

let progress = 0;
let x = 0;
let speed = 0;
let nitro = 100;

let active = false;
let ended = false;

let last = 0;
let sent = 0;

let animationFrame = null;
let countdownTimer = null;
let countdownTimeout = null;

let currentRaceStart = 0;
let winnerCheckRunning = false;

let speedText = null;
let nitroFill = null;
let nitroTitle = null;

let boostActive = false;
let collisionCooldown = 0;
let collisionShake = 0;
let collisionDirection = 0;

const keys = {};

let opponentData = null;

// HELPERS
function say(message) {
  $("msg").textContent = message;
}

function makeCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function playerName() {
  return $("username").value.trim().slice(0, 16) || "Racer";
}

function playerColor() {
  return $("color").value || "#ff405d";
}

function showScreen(id) {
  ["lobby", "waiting", "racing"].forEach(screen => {
    $(screen).classList.toggle("hide", screen !== id);
  });
}

function showError(error) {
  console.error(error);
  say("ERROR: " + (error.message || "Connection failed."));
}

function getPlayers(data = roomData) {
  return Object.values(data.players || {});
}

function setStartButton(visible) {
  $("start").classList.toggle("hide", !visible);
}

function makeMaterial(color, metalness = 0, roughness = 0.6) {
  return new THREE.MeshStandardMaterial({
    color,
    metalness,
    roughness
  });
}

function clearKeys() {
  Object.keys(keys).forEach(key => {
    keys[key] = false;
  });
}

// AUTH
const authReady = signInAnonymously(auth).then(result => {
  uid = result.user.uid;
  return uid;
});

// CREATE ROOM
$("create").onclick = async () => {
  try {
    say("Connecting to Firebase...");
    await authReady;

    const me = {
      uid,
      name: playerName(),
      color: playerColor(),
      progress: 0,
      x: -2.2,
      connected: true
    };

    let roomCode = makeCode();

    while ((await get(ref(db, `rooms/${roomCode}`))).exists()) {
      roomCode = makeCode();
    }

    await set(ref(db, `rooms/${roomCode}/meta`), {
      hostUid: uid,
      status: "waiting",
      createdAt: Date.now(),
      startedAt: 0,
      winnerUid: ""
    });

    await set(ref(db, `rooms/${roomCode}/players/${uid}`), me);

    await onDisconnect(
      ref(db, `rooms/${roomCode}/players/${uid}`)
    ).remove();

    await enterRoom(roomCode);

  } catch (error) {
    showError(error);
  }
};

// JOIN ROOM
$("join").onclick = async () => {
  try {
    say("Connecting to Firebase...");
    await authReady;

    const roomCode = $("code").value.trim().toUpperCase();

    if (!/^[A-Z0-9]{6}$/.test(roomCode)) {
      throw new Error("Enter a valid 6-character room code.");
    }

    const snapshot = await get(ref(db, `rooms/${roomCode}`));

    if (!snapshot.exists()) {
      throw new Error("Room not found. Check the code.");
    }

    const data = snapshot.val();

    if (!data.meta || data.meta.status !== "waiting") {
      throw new Error("Room is not waiting for players.");
    }

    const players = Object.values(data.players || {});
    const existingPlayer = players.some(player => player.uid === uid);

    if (!existingPlayer && players.length >= 2) {
      throw new Error("Room is full!");
    }

    const me = {
      uid,
      name: playerName(),
      color: playerColor(),
      progress: 0,
      x: 2.2,
      connected: true
    };

    await set(ref(db, `rooms/${roomCode}/players/${uid}`), me);

    await onDisconnect(
      ref(db, `rooms/${roomCode}/players/${uid}`)
    ).remove();

    const latest = await get(ref(db, `rooms/${roomCode}/meta`));

    if (!latest.exists() || latest.val().status !== "waiting") {
      throw new Error("Room is no longer available.");
    }

    await enterRoom(roomCode);

  } catch (error) {
    showError(error);
  }
};

// ENTER ROOM
async function enterRoom(roomCode) {
  room = roomCode;

  showScreen("waiting");
  $("roomCode").textContent = roomCode;

  say("Room connected successfully!");

  listenRoom();
}

// ROOM LISTENER
function listenRoom() {
  if (roomUnsubscribe) roomUnsubscribe();

  roomUnsubscribe = onValue(
    ref(db, `rooms/${room}`),

    snapshot => {
      if (!snapshot.exists()) {
        say("Room no longer exists.");
        setStartButton(false);
        return;
      }

      roomData = snapshot.val();

      const meta = roomData.meta || {};
      const players = getPlayers();

      host = uid === meta.hostUid;

      players.sort((a, b) =>
        Number(b.uid === meta.hostUid) -
        Number(a.uid === meta.hostUid)
      );

      const first = players[0];
      const second = players[1];

      $("n1").textContent = first?.name || "Host";
      $("n2").textContent = second?.name || "Waiting for friend";

      $("sw1").style.background = first?.color || "#ff405d";
      $("sw2").style.background = second?.color || "#31b9ff";

      const canStart =
        host &&
        players.length === 2 &&
        meta.status === "waiting";

      setStartButton(canStart);

      if (meta.status === "waiting") {
        $("waitMsg").textContent = second
          ? (host
              ? "Both drivers connected. Start your race!"
              : "Both drivers connected. Waiting for host...")
          : "Share the room code with your friend.";
      }

      if (
        meta.status === "racing" &&
        meta.startedAt &&
        meta.startedAt !== currentRaceStart
      ) {
        startRace(meta.startedAt);
      }

      if (meta.status === "finished") {
        showResult(meta.winnerUid);
      }
    },

    error => showError(error)
  );
}

// COPY ROOM
$("copy").onclick = async () => {
  if (!room) return;

  try {
    await navigator.clipboard.writeText(room);
    alert("Room code copied: " + room);
  } catch {
    alert("Room code: " + room);
  }
};

// START RACE
$("start").onclick = async () => {
  try {
    if (!host || !room) {
      throw new Error("Only the host can start.");
    }

    const snapshot = await get(ref(db, `rooms/${room}`));

    if (!snapshot.exists()) {
      throw new Error("Room not found.");
    }

    const data = snapshot.val();
    const players = Object.values(data.players || {});

    if (players.length !== 2) {
      throw new Error("Wait for the second player.");
    }

    if (data.meta.status !== "waiting") {
      throw new Error("Race has already started.");
    }

    setStartButton(false);

    await update(ref(db, `rooms/${room}/meta`), {
      status: "racing",
      startedAt: Date.now() + 4000,
      winnerUid: ""
    });

  } catch (error) {
    showError(error);
  }
};

// CAR CREATION
function createCar(carColor) {
  const car = new THREE.Group();

  const paint = makeMaterial(carColor, 0.75, 0.22);
  const darkPaint = makeMaterial(0x101722, 0.55, 0.3);

  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x142d43,
    metalness: 0.45,
    roughness: 0.12,
    transparent: true,
    opacity: 0.92
  });

  const rubber = makeMaterial(0x090b10, 0, 0.9);
  const rim = makeMaterial(0xa9b7c5, 0.9, 0.2);

  const light = new THREE.MeshBasicMaterial({
    color: 0xe8f8ff
  });

  const redLight = new THREE.MeshBasicMaterial({
    color: 0xff183d
  });

  function part(geometry, material, px, py, pz) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(px, py, pz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    car.add(mesh);
    return mesh;
  }

  part(new THREE.BoxGeometry(1.75, 0.48, 3.6), paint, 0, 0.58, 0);

  part(new THREE.BoxGeometry(1.68, 0.18, 1.05), paint, 0, 0.82, -1.13);

  part(new THREE.BoxGeometry(1.68, 0.22, 0.8), paint, 0, 0.79, 1.25);

  part(
    new THREE.BoxGeometry(1.28, 0.65, 1.65),
    glass,
    0, 1.08, -0.02
  );

  part(
    new THREE.BoxGeometry(1.2, 0.12, 0.95),
    darkPaint,
    0, 1.44, 0.12
  );

  part(
    new THREE.BoxGeometry(1.72, 0.17, 0.2),
    darkPaint,
    0, 0.38, -1.78
  );

  part(
    new THREE.BoxGeometry(1.72, 0.17, 0.2),
    darkPaint,
    0, 0.38, 1.78
  );

  for (const side of [-1, 1]) {
    part(
      new THREE.BoxGeometry(0.42, 0.12, 0.08),
      light,
      side * 0.57, 0.68, -1.82
    );

    part(
      new THREE.BoxGeometry(0.45, 0.13, 0.08),
      redLight,
      side * 0.55, 0.68, 1.82
    );
  }

  const wheels = [];

  for (const side of [-1, 1]) {
    for (const z of [-1.15, 1.15]) {
      const wheelGroup = new THREE.Group();
      wheelGroup.position.set(side * 0.91, 0.36, z);

      const tire = new THREE.Mesh(
        new THREE.CylinderGeometry(0.34, 0.34, 0.22, 24),
        rubber
      );

      tire.rotation.z = Math.PI / 2;
      tire.castShadow = true;
      wheelGroup.add(tire);

      const hub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.17, 0.17, 0.235, 16),
        rim
      );

      hub.rotation.z = Math.PI / 2;
      wheelGroup.add(hub);

      car.add(wheelGroup);
      wheels.push(wheelGroup);
    }
  }

  part(
    new THREE.BoxGeometry(1.65, 0.09, 0.28),
    darkPaint,
    0, 1.12, 1.65
  );

  for (const side of [-1, 1]) {
    part(
      new THREE.BoxGeometry(0.09, 0.38, 0.09),
      darkPaint,
      side * 0.55, 0.95, 1.55
    );

    part(
      new THREE.BoxGeometry(0.12, 0.18, 2.3),
      darkPaint,
      side * 0.86, 0.37, 0
    );
  }

  const underglow = new THREE.PointLight(carColor, 1.1, 4);
  underglow.position.set(0, 0.15, 0);
  car.add(underglow);

  car.userData.wheels = wheels;
  car.userData.underglow = underglow;

  return car;
}

// ROAD AND SCENERY
function buildRoad() {
  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 300),
    makeMaterial(0x252d38, 0.1, 0.85)
  );

  road.rotation.x = -Math.PI / 2;
  road.position.set(0, -0.08, -110);
  road.receiveShadow = true;
  scene.add(road);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(300, 400),
    makeMaterial(0x244b38)
  );

  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.13;
  ground.position.z = -100;
  scene.add(ground);

  for (const side of [-1, 1]) {
    const edge = new THREE.Mesh(
      new THREE.BoxGeometry(0.2, 0.16, 300),
      makeMaterial(0xd8ff54)
    );

    edge.position.set(side * 6.85, 0.02, -110);
    scene.add(edge);

    const barrier = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.6, 300),
      makeMaterial(0x8794a3, 0.7, 0.3)
    );

    barrier.position.set(side * 7.5, 0.3, -110);
    scene.add(barrier);
  }

  for (let z = -145; z <= 20; z += 9) {
    const mark = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.035, 3.8),
      new THREE.MeshBasicMaterial({ color: 0xf3f5f7 })
    );

    mark.position.set(0, 0.015, z);
    scene.add(mark);
    roadMarks.push(mark);
  }

  const treeMaterial = makeMaterial(0x174c39);
  const trunkMaterial = makeMaterial(0x69452e);

  const buildingMaterials = [
    makeMaterial(0x26384e),
    makeMaterial(0x35445a),
    makeMaterial(0x202d40),
    makeMaterial(0x47546a)
  ];

  for (let z = -145; z <= 20; z += 13) {
    for (const side of [-1, 1]) {
      const tree = new THREE.Group();

      const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.16, 0.22, 1.5, 8),
        trunkMaterial
      );

      trunk.position.y = 0.75;
      tree.add(trunk);

      const leaves = new THREE.Mesh(
        new THREE.ConeGeometry(1.25, 3.2, 8),
        treeMaterial
      );

      leaves.position.y = 2.7;
      tree.add(leaves);

      tree.position.set(side * (10 + Math.random() * 3), 0, z);
      scene.add(tree);

      scenery.push({ object: tree });

      const buildingHeight = 5 + Math.random() * 12;

      const building = new THREE.Mesh(
        new THREE.BoxGeometry(
          3 + Math.random() * 3,
          buildingHeight,
          3 + Math.random() * 3
        ),
        buildingMaterials[
          Math.floor(Math.random() * buildingMaterials.length)
        ]
      );

      building.position.set(
        side * (19 + Math.random() * 8),
        buildingHeight / 2,
        z - 5
      );

      building.castShadow = true;
      scene.add(building);

      scenery.push({ object: building });
    }
  }

  // ROAD LIGHTS
  for (let z = -140; z <= 15; z += 25) {
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.07, 0.09, 4, 8),
        makeMaterial(0x303e50, 0.5)
      );

      pole.position.set(side * 8.4, 2, z);
      scene.add(pole);

      const lamp = new THREE.Mesh(
        new THREE.SphereGeometry(0.18, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xd8ffb0 })
      );

      lamp.position.set(side * 8.4, 4.05, z);
      scene.add(lamp);

      scenery.push({ object: pole });
      scenery.push({ object: lamp });
    }
  }
}

// HUD AND MOBILE CONTROLS
function createGameHUD() {
  const stage = $("stage");

  const oldHud = stage.querySelector(".game-hud");
  const oldControls = stage.querySelector(".touch-controls");

  if (oldHud) oldHud.remove();
  if (oldControls) oldControls.remove();

  const hud = document.createElement("div");
  hud.className = "game-hud";

  hud.innerHTML = `
    <div class="speed-panel">
      <div class="speed-number" id="speedNumber">0</div>
      <div class="speed-unit">KM / H</div>
    </div>

    <div class="nitro-panel">
      <div class="nitro-title">
        <span id="nitroTitle">NITRO BOOST</span>
        <span id="nitroPercent">100%</span>
      </div>

      <div class="nitro-track">
        <div class="nitro-fill" id="nitroFill"></div>
      </div>
    </div>
  `;

  stage.appendChild(hud);

  speedText = hud.querySelector("#speedNumber");
  nitroFill = hud.querySelector("#nitroFill");
  nitroTitle = hud.querySelector("#nitroTitle");

  const controls = document.createElement("div");
  controls.className = "touch-controls";

  controls.innerHTML = `
    <div class="control-group">
      <button id="touchLeft">◀</button>
      <button id="touchRight">▶</button>
    </div>

    <div class="control-group">
      <button class="brake-touch" id="touchBrake">BRAKE</button>
      <button class="accelerate-touch" id="touchAccelerate">GO</button>
      <button class="boost-touch" id="touchBoost">NITRO</button>
    </div>
  `;

  stage.appendChild(controls);

  const bindTouch = (id, key) => {
    const button = document.getElementById(id);

    const press = event => {
      event.preventDefault();
      keys[key] = true;

      try {
        button.setPointerCapture(event.pointerId);
      } catch {}
    };

    const release = event => {
      if (event) event.preventDefault();
      keys[key] = false;
    };

    button.addEventListener("pointerdown", press);
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("lostpointercapture", release);
    button.addEventListener("contextmenu", e => e.preventDefault());
  };

  bindTouch("touchLeft", "a");
  bindTouch("touchRight", "d");
  bindTouch("touchBrake", "s");
  bindTouch("touchAccelerate", "w");
  bindTouch("touchBoost", "shift");
}

// BUILD WORLD
function buildWorld() {
  const root = $("three");

  cars = {};
  scenery = [];
  roadMarks = [];
  opponentData = null;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x91b9cf);
  scene.fog = new THREE.Fog(0x91b9cf, 55, 180);

  camera = new THREE.PerspectiveCamera(
    68,
    root.clientWidth / Math.max(root.clientHeight, 1),
    0.1,
    350
  );

  camera.position.set(0, 4.5, 9.5);

  if (renderer) {
    renderer.dispose();
    renderer.domElement.remove();
  }

  renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: "high-performance"
  });

  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio || 1, 1.5)
  );

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  root.innerHTML = "";
  root.appendChild(renderer.domElement);

  scene.add(
    new THREE.HemisphereLight(0xd9efff, 0x35503d, 2.1)
  );

  const sun = new THREE.DirectionalLight(0xfff0d5, 2.8);
  sun.position.set(-15, 28, 15);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -25;
  sun.shadow.camera.right = 25;
  sun.shadow.camera.top = 25;
  sun.shadow.camera.bottom = -25;
  scene.add(sun);

  buildRoad();

  const players = getPlayers();
  const me = players.find(p => p.uid === uid);
  const opponent = players.find(p => p.uid !== uid);

  if (!me) {
    throw new Error("Your player data is missing.");
  }

  // Each player starts in a separate lane.
  x = host ? -2.2 : 2.2;

  cars[uid] = createCar(me.color || "#ff405d");
  cars[uid].position.set(x, 0, 0);
  scene.add(cars[uid]);

  if (opponent) {
    opponentData = opponent;

    cars[opponent.uid] = createCar(opponent.color || "#31b9ff");
    cars[opponent.uid].position.set(
      Number(opponent.x) || (host ? 2.2 : -2.2),
      0,
      0
    );

    scene.add(cars[opponent.uid]);
  }

  createGameHUD();
  resizeGame();
}

// RESIZE
function resizeGame() {
  if (!renderer || !camera) return;

  const element = $("three");

  const width = Math.max(element.clientWidth, 1);
  const height = Math.max(element.clientHeight, 1);

  renderer.setSize(width, height, false);

  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

// START RACE
function startRace(startTime) {
  if (startTime === currentRaceStart) return;

  currentRaceStart = startTime;

  active = false;
  ended = false;
  winnerCheckRunning = false;

  progress = 0;
  speed = 0;
  nitro = 100;
  boostActive = false;

  collisionCooldown = 0;
  collisionShake = 0;
  collisionDirection = 0;

  sent = 0;
  clearKeys();

  if (playersUnsubscribe) {
    playersUnsubscribe();
    playersUnsubscribe = null;
  }

  if (countdownTimer) clearInterval(countdownTimer);
  if (countdownTimeout) clearTimeout(countdownTimeout);

  showScreen("racing");

  try {
    buildWorld();
  } catch (error) {
    showError(error);
    return;
  }

  $("result").classList.add("hide");
  $("count").classList.remove("hide");

  $("p1").textContent = "YOU 0%";
  $("p2").textContent = "RIVAL 0%";
  $("bar1").style.width = "0%";

  update(ref(db, `rooms/${room}/players/${uid}`), {
    progress: 0,
    x,
    finishedAt: null
  }).catch(showError);

  function updateCountdown() {
    const remaining = startTime - Date.now();

    if (remaining > 0) {
      $("count").textContent = Math.ceil(remaining / 1000);
    } else {
      $("count").textContent = "GO!";
      active = true;

      clearInterval(countdownTimer);

      countdownTimeout = setTimeout(() => {
        $("count").classList.add("hide");
      }, 700);
    }
  }

  updateCountdown();
  countdownTimer = setInterval(updateCountdown, 100);

  // OPPONENT DATA LISTENER
  playersUnsubscribe = onValue(
    ref(db, `rooms/${room}/players`),

    snapshot => {
      const players = Object.values(snapshot.val() || {});

      const opponent = players.find(player => player.uid !== uid);

      if (opponent) {
        opponentData = opponent;

        if (!cars[opponent.uid] && scene) {
          cars[opponent.uid] = createCar(
            opponent.color || "#31b9ff"
          );

          scene.add(cars[opponent.uid]);
        }

        $("p2").textContent =
          "RIVAL " + Math.floor(
            (Number(opponent.progress) || 0) * 100
          ) + "%";
      }

      // HOST CHECKS WINNER
      if (host && !winnerCheckRunning) {
        const finishedPlayer = players.find(
          player => player.finishedAt
        );

        if (finishedPlayer) {
          winnerCheckRunning = true;

          runTransaction(
            ref(db, `rooms/${room}/meta`),

            meta => {
              if (
                meta &&
                meta.status === "racing" &&
                !meta.winnerUid
              ) {
                meta.winnerUid = finishedPlayer.uid;
                meta.status = "finished";
              }

              return meta;
            }
          ).catch(error => {
            winnerCheckRunning = false;
            showError(error);
          });
        }
      }
    },

    error => showError(error)
  );
}

// KEYBOARD CONTROLS
window.addEventListener("keydown", event => {
  const key = event.key.toLowerCase();

  if (
    key.startsWith("arrow") ||
    key === " "
  ) {
    event.preventDefault();
  }

  keys[key] = true;
});

window.addEventListener("keyup", event => {
  keys[event.key.toLowerCase()] = false;
});

window.addEventListener("blur", clearKeys);

// HUD UPDATE
function updateHUD() {
  if (speedText) {
    speedText.textContent = Math.round(speed);
  }

  if (nitroFill) {
    nitroFill.style.width = nitro + "%";
  }

  const percent = $("nitroPercent");

  if (percent) {
    percent.textContent = Math.round(nitro) + "%";
  }

  if (nitroTitle) {
    nitroTitle.classList.toggle(
      "nitro-active",
      boostActive
    );
  }
}

// COLLISION SYSTEM
function checkCollision(dt) {
  if (!opponentData || !cars[uid]) return;

  const opponentProgress = Number(opponentData.progress) || 0;
  const opponentX = Number(opponentData.x) || 0;

  const relativeZ =
    (progress - opponentProgress) * RACE_LENGTH;

  const distanceX = x - opponentX;

  const closeBehindOrAhead =
    Math.abs(relativeZ) < COLLISION_DISTANCE;

  const closeSideways =
    Math.abs(distanceX) < COLLISION_WIDTH;

  if (closeBehindOrAhead && closeSideways) {
    const direction = distanceX === 0
      ? (uid > opponentData.uid ? 1 : -1)
      : Math.sign(distanceX);

    if (collisionCooldown <= 0) {
      collisionCooldown = 0.75;
      collisionShake = 0.35;
      collisionDirection = direction;

      speed *= 0.72;

      // Push the local car away from the opponent.
      x += direction * 0.9;
      x = THREE.MathUtils.clamp(x, -ROAD_LIMIT, ROAD_LIMIT);
    }

    // Prevent cars from occupying the same space.
    const safeGap = 2.35;

    if (Math.abs(distanceX) < safeGap) {
      const push = (safeGap - Math.abs(distanceX)) * direction;

      x += push * Math.min(dt * 5, 0.5);

      x = THREE.MathUtils.clamp(
        x,
        -ROAD_LIMIT,
        ROAD_LIMIT
      );
    }
  }

  collisionCooldown = Math.max(0, collisionCooldown - dt);
  collisionShake = Math.max(0, collisionShake - dt);
}

// GAME LOOP
function gameLoop(time) {
  animationFrame = requestAnimationFrame(gameLoop);

  const dt = Math.min((time - last) / 1000, 0.04) || 0;
  last = time;

  if (active && !ended && cars[uid]) {
    const accelerating = keys.w || keys.arrowup;
    const braking = keys.s || keys.arrowdown;

    const steeringLeft = keys.a || keys.arrowleft;
    const steeringRight = keys.d || keys.arrowright;

    boostActive =
      Boolean(keys.shift) &&
      nitro > 0 &&
      speed > 20;

    // NITRO
    if (boostActive) {
      nitro = Math.max(0, nitro - 25 * dt);
    } else {
      nitro = Math.min(100, nitro + 5 * dt);
    }

    // ACCELERATION
    const maxSpeed = boostActive ? 310 : 250;
    const acceleration = boostActive ? 25 : 17;

    if (accelerating) {
      speed += acceleration * dt;
    } else {
      speed -= 7 * dt;
    }

    if (braking) {
      speed -= 30 * dt;
    }

    speed = THREE.MathUtils.clamp(speed, 0, maxSpeed);

    // STEERING
    const steeringPower = 5.8 + speed / 75;

    if (steeringLeft) x -= steeringPower * dt;
    if (steeringRight) x += steeringPower * dt;

    x = THREE.MathUtils.clamp(x, -ROAD_LIMIT, ROAD_LIMIT);

    // COLLISION
    checkCollision(dt);

    // PROGRESS - LONGER RACE
    progress = Math.min(
      1,
      progress + (speed * dt) / PROGRESS_DISTANCE
    );

    const myCar = cars[uid];

    // SMOOTH CAR MOVEMENT
    myCar.position.x = THREE.MathUtils.damp(
      myCar.position.x,
      x,
      9,
      dt
    );

    // STEERING BODY TILT
    const targetRotation = steeringLeft
      ? 0.12
      : steeringRight
        ? -0.12
        : 0;

    myCar.rotation.z = THREE.MathUtils.damp(
      myCar.rotation.z,
      targetRotation,
      7,
      dt
    );

    // COLLISION SHAKE
    if (collisionShake > 0) {
      myCar.rotation.y =
        Math.sin(time * 0.06) * collisionShake * collisionDirection;
    } else {
      myCar.rotation.y = THREE.MathUtils.damp(
        myCar.rotation.y,
        0,
        8,
        dt
      );
    }

    // WHEELS
    myCar.userData.wheels.forEach(wheel => {
      wheel.rotation.x -= speed * dt * 0.035;
    });

    // THIRD PERSON CAMERA
    const targetCameraX = myCar.position.x * 0.42;

    camera.position.x = THREE.MathUtils.damp(
      camera.position.x,
      targetCameraX,
      4,
      dt
    );

    camera.position.y = THREE.MathUtils.damp(
      camera.position.y,
      4.1 + speed / 150,
      3,
      dt
    );

    camera.position.z = THREE.MathUtils.damp(
      camera.position.z,
      9.5 + (boostActive ? 1.2 : 0),
      4,
      dt
    );

    camera.lookAt(
      myCar.position.x * 0.25,
      0.9,
      -6
    );

    // ROAD MOVEMENT
    const roadMovement = speed * dt * 0.045;

    roadMarks.forEach(mark => {
      mark.position.z += roadMovement;

      if (mark.position.z > 15) {
        mark.position.z -= 165;
      }
    });

    // SCENERY MOVEMENT
    scenery.forEach(item => {
      item.object.position.z += roadMovement;

      if (item.object.position.z > 22) {
        item.object.position.z -= 170;
      }
    });

    // OPPONENT POSITION
    if (opponentData) {
      const opponentId = opponentData.uid;
      const opponentCar = cars[opponentId];

      if (opponentCar) {
        const targetZ =
          (progress - (Number(opponentData.progress) || 0)) *
          RACE_LENGTH;

        opponentCar.position.z = THREE.MathUtils.damp(
          opponentCar.position.z,
          targetZ,
          5,
          dt
        );

        opponentCar.position.x = THREE.MathUtils.damp(
          opponentCar.position.x,
          Number(opponentData.x) || 0,
          8,
          dt
        );

        opponentCar.userData.wheels.forEach(wheel => {
          wheel.rotation.x -= speed * dt * 0.025;
        });
      }
    }

    // PROGRESS HUD
    const myPercent = Math.floor(progress * 100);

    $("p1").textContent = "YOU " + myPercent + "%";
    $("bar1").style.width = myPercent + "%";

    updateHUD();

    // SEND POSITION TO FIREBASE
    if (time - sent > 100) {
      sent = time;

      update(ref(db, `rooms/${room}/players/${uid}`), {
        progress,
        x,
        updatedAt: Date.now()
      }).catch(showError);
    }

    // FINISH LINE
    if (progress >= 1) {
      ended = true;
      active = false;

      update(ref(db, `rooms/${room}/players/${uid}`), {
        progress: 1,
        x,
        finishedAt: Date.now()
      }).catch(showError);
    }
  }

  if (renderer && scene && camera) {
    renderer.render(scene, camera);
  }
}

// RESULT
function showResult(winnerUid) {
  if (!winnerUid) return;

  active = false;
  ended = true;
  clearKeys();

  $("winner").textContent =
    winnerUid === uid ? "YOU WIN!" : "RIVAL WINS!";

  $("wintext").textContent =
    "The first driver crossed the finish line.";

  $("result").classList.remove("hide");
}

// REMATCH
$("rematch").onclick = async () => {
  try {
    if (!host) {
      alert("Ask the host to start the rematch.");
      return;
    }

    const snapshot = await get(ref(db, `rooms/${room}`));

    if (!snapshot.exists()) {
      throw new Error("Room not found.");
    }

    const data = snapshot.val();
    const players = Object.values(data.players || {});

    if (players.length !== 2) {
      throw new Error("Both players must be in the room.");
    }

    if (data.meta.status !== "finished") {
      throw new Error("The current race has not finished.");
    }

    // RESET BOTH PLAYERS
    const resetData = {};

    players.forEach((player, index) => {
      resetData[`rooms/${room}/players/${player.uid}/progress`] = 0;

      resetData[`rooms/${room}/players/${player.uid}/x`] =
        index === 0 ? -2.2 : 2.2;

      resetData[`rooms/${room}/players/${player.uid}/finishedAt`] = null;
    });

    await update(ref(db), resetData);

    // START A FRESH RACE
    await update(ref(db, `rooms/${room}/meta`), {
      status: "racing",
      winnerUid: "",
      startedAt: Date.now() + 4000
    });

  } catch (error) {
    showError(error);
  }
};

// LEAVE ROOM
async function leaveRoom() {
  active = false;
  ended = true;
  clearKeys();

  if (roomUnsubscribe) {
    roomUnsubscribe();
    roomUnsubscribe = null;
  }

  if (playersUnsubscribe) {
    playersUnsubscribe();
    playersUnsubscribe = null;
  }

  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }

  if (countdownTimeout) {
    clearTimeout(countdownTimeout);
    countdownTimeout = null;
  }

  if (room && uid) {
    try {
      await remove(ref(db, `rooms/${room}/players/${uid}`));
    } catch (error) {
      console.error(error);
    }
  }

  room = null;
  roomData = {};
  host = false;
  currentRaceStart = 0;
  winnerCheckRunning = false;
  opponentData = null;

  showScreen("lobby");
  setStartButton(false);

  say("Connect and invite a friend.");

  if (renderer) {
    renderer.dispose();
    renderer.domElement.remove();
    renderer = null;
  }

  if (animationFrame) {
    cancelAnimationFrame(animationFrame);
    animationFrame = null;
  }

  scene = null;
  camera = null;
  cars = {};
  scenery = [];
  roadMarks = [];

  speedText = null;
  nitroFill = null;
  nitroTitle = null;

  $("three").innerHTML = "";
}

// BUTTONS
$("leave").onclick = leaveRoom;
$("exit").onclick = leaveRoom;

$("back").onclick = () => {
  $("result").classList.add("hide");
  showScreen("waiting");
};

// RESIZE
window.addEventListener("resize", resizeGame);

window.addEventListener("orientationchange", () => {
  setTimeout(resizeGame, 250);
});

// AUTH ERROR
authReady.catch(error => {
  showError(error);
  $("create").disabled = true;
  $("join").disabled = true;
});

// START GAME LOOP
requestAnimationFrame(gameLoop);