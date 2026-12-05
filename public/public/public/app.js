
const socket = io();

const $ = id => document.getElementById(id);

let roomCode = null;
let role = null;
let localStream = null;
let hostId = null;

const peers = new Map();
const viewerIds = new Set();
const pendingCandidates = new Map();

const config = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" }
  ]
};

function showRoom() {
  $("home").classList.add("hidden");
  $("room").classList.remove("hidden");
  $("codeDisplay").textContent = roomCode;
}

function setStatus(message) {
  $("status").textContent = message;
}

function updateVideo(stream) {
  $("screenVideo").srcObject = stream;
  $("placeholder").classList.toggle("hidden", !!stream);
}

async function createRoom() {
  socket.emit("create-room", result => {
    if (!result.success) return;

    roomCode = result.code;
    role = "host";

    $("roleText").textContent = "Criador da sala";
    $("startBtn").classList.remove("hidden");
    $("deleteBtn").classList.remove("hidden");

    showRoom();
    setStatus("Sala criada");
  });
}

function joinRoom() {
  const code = $("roomCode").value.trim().toUpperCase();

  if (code.length !== 5) {
    alert("Digite um código válido de 5 caracteres.");
    return;
  }

  socket.emit("join-room", code);
}

async function createPeer(viewerId) {
  if (!localStream || role !== "host") return;

  if (peers.has(viewerId)) {
    peers.get(viewerId).close();
    peers.delete(viewerId);
  }

  const pc = new RTCPeerConnection(config);
  peers.set(viewerId, pc);

  localStream.getTracks().forEach(track => {
    pc.addTrack(track, localStream);
  });

  pc.onicecandidate = event => {
    if (event.candidate) {
      socket.emit("ice-candidate", {
        target: viewerId,
        candidate: event.candidate
      });
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  socket.emit("offer", {
    target: viewerId,
    offer
  });
}

async function startTransmission() {
  try {
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 3840 },
        height: { ideal: 2160 },
        frameRate: { ideal: 60, max: 60 }
      },
      audio: false
    });

    updateVideo(localStream);

    const track = localStream.getVideoTracks()[0];

    track.addEventListener("ended", stopTransmission);

    $("startBtn").classList.add("hidden");
    $("stopBtn").classList.remove("hidden");

    setStatus("Transmitindo");
    socket.emit("start-stream");

    for (const id of viewerIds) {
      await createPeer(id);
    }

  } catch (error) {
    console.error(error);
    alert("Não foi possível iniciar o compartilhamento.");
  }
}

function stopTransmission() {
  if (!localStream) return;

  localStream.getTracks().forEach(track => track.stop());
  localStream = null;

  peers.forEach(pc => pc.close());
  peers.clear();

  updateVideo(null);

  $("startBtn").classList.remove("hidden");
  $("stopBtn").classList.add("hidden");

  setStatus("Transmissão parada");
  socket.emit("stop-stream");
}

async function leaveRoom() {
  if (role === "host" && localStream) {
    stopTransmission();
  }

  peers.forEach(pc => pc.close());
  peers.clear();
  viewerIds.clear();

  socket.emit("leave-room");

  roomCode = null;
  role = null;
  hostId = null;

  updateVideo(null);

  $("room").classList.add("hidden");
  $("home").classList.remove("hidden");

  $("startBtn").classList.remove("hidden");
  $("stopBtn").classList.add("hidden");
  $("deleteBtn").classList.add("hidden");
}

$("createBtn").onclick = createRoom;
$("joinBtn").onclick = joinRoom;
$("startBtn").onclick = startTransmission;
$("stopBtn").onclick = stopTransmission;
$("leaveBtn").onclick = leaveRoom;

$("deleteBtn").onclick = () => {
  if (!confirm("Tem certeza que deseja excluir esta sala?")) return;

  socket.emit("delete-room");
  leaveRoom();
};

$("copyBtn").onclick = async () => {
  const link = location.origin + "/?room=" + roomCode;

  try {
    await navigator.clipboard.writeText(link);
    $("copyBtn").textContent = "Link copiado!";
  } catch {
    prompt("Copie seu link:", link);
  }
};

$("roomCode").addEventListener("input", event => {
  event.target.value = event.target.value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
});

socket.on("viewer-joined", async ({ viewerId }) => {
  viewerIds.add(viewerId);

  if (localStream) {
    await createPeer(viewerId);
  }
});

socket.on("viewer-left", viewerId => {
  viewerIds.delete(viewerId);

  if (peers.has(viewerId)) {
    peers.get(viewerId).close();
    peers.delete(viewerId);
  }
});

socket.on("room-joined", data => {
  roomCode = data.code;
  role = "viewer";
  hostId = data.hostId;

  $("roleText").textContent = "Participante";
  $("startBtn").classList.add("hidden");
  $("deleteBtn").classList.add("hidden");

  showRoom();

  setStatus(data.streaming
    ? "Conectando transmissão"
    : "Aguardando transmissão"
  );
});

socket.on("offer", async ({ offer, hostId: id }) => {
  hostId = id;

  const pc = new RTCPeerConnection(config);
  peers.set(hostId, pc);

  pc.ontrack = event => {
    updateVideo(event.streams[0]);
    setStatus("Assistindo transmissão");
  };

  pc.onicecandidate = event => {
    if (event.candidate) {
      socket.emit("ice-candidate", {
        target: hostId,
        candidate: event.candidate
      });
    }
  };

  await pc.setRemoteDescription(offer);

  const candidates = pendingCandidates.get(hostId) || [];

  for (const candidate of candidates) {
    await pc.addIceCandidate(candidate);
  }

  pendingCandidates.delete(hostId);

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  socket.emit("answer", {
    target: hostId,
    answer
  });
});

socket.on("answer", async ({ answer, viewerId }) => {
  const pc = peers.get(viewerId);

  if (pc) {
    await pc.setRemoteDescription(answer);

    const candidates = pendingCandidates.get(viewerId) || [];

    for (const candidate of candidates) {
      await pc.addIceCandidate(candidate);
    }

    pendingCandidates.delete(viewerId);
  }
});

socket.on("ice-candidate", async ({ candidate, sender }) => {
  const pc = peers.get(sender);

  if (pc && pc.remoteDescription) {
    try {
      await pc.addIceCandidate(candidate);
    } catch (error) {
      console.error(error);
    }
  } else {
    if (!pendingCandidates.has(sender)) {
      pendingCandidates.set(sender, []);
    }

    pendingCandidates.get(sender).push(candidate);
  }
});

socket.on("participants", count => {
  $("participants").textContent = count;
});

socket.on("stream-status", streaming => {
  if (!streaming) {
    updateVideo(null);
    setStatus("Transmissão parada");

    peers.forEach(pc => pc.close());
    peers.clear();
  } else {
    setStatus("Conectando transmissão");
  }
});

socket.on("room-error", message => {
  alert(message);
});

socket.on("room-closed", () => {
  alert("O criador encerrou esta sala.");

  peers.forEach(pc => pc.close());
  peers.clear();

  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }

  roomCode = null;
  role = null;

  updateVideo(null);

  $("room").classList.add("hidden");
  $("home").classList.remove("hidden");
});

const initialCode = new URLSearchParams(location.search).get("room");

if (initialCode) {
  $("roomCode").value = initialCode.toUpperCase();
}
