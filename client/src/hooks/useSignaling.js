import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import { createCloudflareSocket, shouldUseCloudflareSocket } from '../lib/cloudflareSocket';

const SIGNALING_SERVER_PORT = 3001;
const DEVICE_ID_STORAGE_KEY = 'lan-share-device-id';
export const WAKEUP_RECONNECT_GAP_MS = 10 * 60 * 1000;
export const PENDING_OUTBOUND_TTL_MS = 20000;

export function resolveServerUrl() {
    const envUrl = import.meta.env?.VITE_SERVER_URL;
    if (envUrl) return envUrl;
    if (typeof window !== 'undefined' && window.location) {
        return `${window.location.protocol}//${window.location.hostname}:${SIGNALING_SERVER_PORT}`;
    }
    return `http://localhost:${SIGNALING_SERVER_PORT}`;
}

export const SERVER_URL = resolveServerUrl();

export function isWorkersDevUrl(url) {
    return typeof url === 'string' && /\.workers\.dev(\/|$|:)/i.test(url);
}

export function shouldShowServerWakeupBanner(
    serverUrl = SERVER_URL,
    envFlag = import.meta.env?.VITE_SHOW_WAKEUP_BANNER
) {
    return envFlag !== 'false' && !isWorkersDevUrl(serverUrl);
}

export const SHOW_SERVER_WAKEUP_BANNER = shouldShowServerWakeupBanner();

export function computeServerStatusMessage({
    isConnected,
    disconnectElapsed,
    hasConnectedOnce = false,
    lastConnectedAt = 0,
    hasActiveTransfer = false,
    showWakeupBanner = SHOW_SERVER_WAKEUP_BANNER,
    now = Date.now(),
}) {
    if (isConnected) return null;

    const isInitialOrLongGap = !hasConnectedOnce || (lastConnectedAt > 0 && (now - lastConnectedAt) > WAKEUP_RECONNECT_GAP_MS);
    const canShowWakeup = Boolean(showWakeupBanner) && !hasActiveTransfer && isInitialOrLongGap;

    if (canShowWakeup && disconnectElapsed > 3000 && disconnectElapsed < 60000) {
        return {
            title: 'Server is starting up…',
            description: 'This app uses a free-tier server, which may sleep when inactive. Startup usually takes up to a minute.',
            type: 'warning',
        };
    }

    if (!hasActiveTransfer && disconnectElapsed >= 60000) {
        return {
            title: 'Connection issue',
            description: 'The server may be offline or unavailable. Please try again later.',
            type: 'error',
        };
    }

    return null;
}

export function resolvePendingOutboundPeer(pending, peers, now = Date.now()) {
    if (!pending || !Array.isArray(peers)) return { expired: false, peer: null };
    if (now - pending.queuedAt > PENDING_OUTBOUND_TTL_MS) {
        return { expired: true, peer: null };
    }
    const byId = pending.targetPeerId ? peers.find((p) => p.id === pending.targetPeerId) : null;
    if (byId) return { expired: false, peer: byId };
    const byDeviceId = pending.targetDeviceId
        ? peers.find((p) => p.deviceId && p.deviceId === pending.targetDeviceId)
        : null;
    return { expired: false, peer: byDeviceId || null };
}

const DISCOVERY_ICE_SERVERS = [
    {
        urls: [
            'stun:stun.l.google.com:19302',
            'stun:stun1.l.google.com:19302'
        ]
    }
];

export function parseRoomFromHash(hash) {
    if (typeof hash !== 'string' || !hash) return null;
    const cleanHash = hash.startsWith('#') ? hash.slice(1) : hash;
    const match = cleanHash.match(/(?:^|[/?&;#])room=([A-Za-z0-9_-]+)(?:[/?&;#]|$)/i);
    if (match && match[1]) {
        return match[1].slice(0, 16).toUpperCase();
    }
    return null;
}

function createDeviceId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }

    return `device-${Math.random().toString(36).slice(2, 12)}`;
}

function getOrCreateDeviceId() {
    try {
        if (typeof localStorage !== 'undefined') {
            const existingDeviceId = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
            if (existingDeviceId) {
                return existingDeviceId;
            }

            const newDeviceId = createDeviceId();
            localStorage.setItem(DEVICE_ID_STORAGE_KEY, newDeviceId);
            return newDeviceId;
        }
    } catch {
        // Fallback for Safari private browsing or disabled storage
    }

    return createDeviceId();
}

function extractPrivateIpv4(candidateValue) {
    if (typeof candidateValue !== 'string') {
        return null;
    }

    const match = candidateValue.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (!match) {
        return null;
    }

    const ip = match[1];
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) {
        return null;
    }

    const [first, second] = parts;
    const isPrivateRange =
        first === 10 ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168);

    return isPrivateRange ? ip : null;
}

function extractIpv4(candidateValue) {
    if (typeof candidateValue !== 'string') {
        return null;
    }

    const match = candidateValue.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (!match) {
        return null;
    }

    const ip = match[1];
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) {
        return null;
    }

    return ip;
}

function getLanFingerprint(ipAddress) {
    const parts = ipAddress.split('.');
    if (parts.length !== 4) {
        return null;
    }

    return `lan:ipv4:${parts[0]}.${parts[1]}.${parts[2]}`;
}

function getWanFingerprint(ipAddress) {
    return ipAddress ? `wan:ipv4:${ipAddress}` : null;
}

function parseCandidateType(candidateValue) {
    if (typeof candidateValue !== 'string') {
        return null;
    }

    const match = candidateValue.match(/\btyp\s+([a-z0-9]+)/i);
    return match ? match[1].toLowerCase() : null;
}

function collectFingerprintsFromCandidate(candidate) {
    if (!candidate) {
        return [];
    }

    const candidateValue = candidate.candidate || '';
    const candidateType = candidate.type || parseCandidateType(candidateValue);
    const fingerprints = [];

    const candidateAddress = extractIpv4(candidate.address) || extractIpv4(candidateValue);
    const privateAddress =
        extractPrivateIpv4(candidate.address) ||
        extractPrivateIpv4(candidate.relatedAddress) ||
        extractPrivateIpv4(candidateValue);

    if (privateAddress && (candidateType === 'host' || candidateType === 'srflx' || !candidateType)) {
        const lanFingerprint = getLanFingerprint(privateAddress);
        if (lanFingerprint) {
            fingerprints.push(lanFingerprint);
        }
    }

    if (candidateType === 'srflx' || candidateType === 'prflx') {
        const wanFingerprint = getWanFingerprint(candidateAddress);
        if (wanFingerprint) {
            fingerprints.push(wanFingerprint);
        }
    }

    return fingerprints;
}

async function detectLocalNetworkFingerprints() {
    if (typeof RTCPeerConnection === 'undefined') {
        return [];
    }

    const pc = new RTCPeerConnection({ iceServers: DISCOVERY_ICE_SERVERS });
    const fingerprints = new Set();

    return new Promise((resolve) => {
        let settled = false;
        const timeout = window.setTimeout(finish, 3000);

        function finish() {
            if (settled) {
                return;
            }

            settled = true;
            window.clearTimeout(timeout);
            pc.close();

            resolve(Array.from(fingerprints).sort());
        }

        pc.onicecandidate = (event) => {
            if (!event.candidate) {
                finish();
                return;
            }

            collectFingerprintsFromCandidate(event.candidate).forEach((fingerprint) => {
                fingerprints.add(fingerprint);
            });
        };

        pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') {
                finish();
            }
        };

        pc.createDataChannel('network-probe');
        pc.createOffer()
            .then((offer) => pc.setLocalDescription(offer))
            .catch(() => finish());
    });
}

export function useSignaling(displayName) {
    const [socket, setSocket] = useState(null);
    const [peers, setPeers] = useState([]);
    const [isConnected, setIsConnected] = useState(false);
    const [isReconnecting, setIsReconnecting] = useState(false); // Track reconnection attempts
    const [myId, setMyId] = useState(null);
    const [connectionStartTime, setConnectionStartTime] = useState(() => Date.now());
    const [networkFingerprints, setNetworkFingerprints] = useState([]);
    const [deviceId] = useState(() => getOrCreateDeviceId());
    const [serverUrl, setServerUrl] = useState('');
    const [transportName, setTransportName] = useState('pending');
    const [roomCode, setRoomCode] = useState(() => {
        if (typeof window !== 'undefined' && window.location.hash) {
            return parseRoomFromHash(window.location.hash);
        }
        return null;
    });
    const currentRoomRef = useRef(roomCode);
    useEffect(() => {
        currentRoomRef.current = roomCode;
    }, [roomCode]);
    const joinedThisConnectionRef = useRef(false);
    const hasConnectedOnceRef = useRef(false);
    const lastConnectedAtRef = useRef(0);
    const [hasConnectedOnce, setHasConnectedOnce] = useState(false);
    const [lastConnectedAt, setLastConnectedAt] = useState(0);
    const [serverDebug, setServerDebug] = useState({
        publicIp: null,
        networkFingerprints: [],
        deviceId: null,
        roomCode: null,
        visiblePeers: []
    });

    const joinRoom = useCallback((code) => {
        if (!code) return;
        const sanitized = String(code).replace(/\s+/g, '').toUpperCase().slice(0, 16);
        if (!/^[A-Z0-9_-]+$/.test(sanitized)) return;

        currentRoomRef.current = sanitized;
        setRoomCode(sanitized);
        if (typeof window !== 'undefined') {
            const targetHash = `#room=${sanitized}`;
            if (window.location.hash !== targetHash) {
                window.location.hash = targetHash;
            }
        }
        if (socket && isConnected) {
            socket.emit('join-room', { roomCode: sanitized });
        }
    }, [socket, isConnected]);

    const leaveRoom = useCallback(() => {
        currentRoomRef.current = null;
        setRoomCode(null);
        if (typeof window !== 'undefined' && window.location.hash) {
            if (window.location.hash.includes('room=')) {
                const cleanHash = window.location.hash
                    .replace(/(?:^#|[&;?])room=[^&;#]*/i, '')
                    .replace(/^[&;?]/, '');
                const targetUrl = window.location.pathname + window.location.search + (cleanHash ? '#' + cleanHash : '');
                history.replaceState(null, '', targetUrl);
            }
        }
        if (socket && isConnected) {
            socket.emit('leave-room');
        }
    }, [socket, isConnected]);

    // Keep roomCode synchronized with window hash changes
    useEffect(() => {
        if (typeof window === 'undefined') return;

        const handleHashChange = () => {
            const newRoom = parseRoomFromHash(window.location.hash);
            if (newRoom === currentRoomRef.current) {
                return;
            }

            currentRoomRef.current = newRoom;
            setRoomCode(newRoom);

            if (socket && isConnected) {
                if (newRoom) {
                    socket.emit('join-room', { roomCode: newRoom });
                } else {
                    socket.emit('leave-room');
                }
            }
        };

        window.addEventListener('hashchange', handleHashChange);
        return () => window.removeEventListener('hashchange', handleHashChange);
    }, [socket, isConnected]);

    useEffect(() => {
        let cancelled = false;

        detectLocalNetworkFingerprints().then((fingerprints) => {
            if (!cancelled) {
                setNetworkFingerprints(fingerprints);
            }
        });

        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        const url = resolveServerUrl();

        console.log("Connecting to signaling server:", url);
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setServerUrl(url);

        // Immediate non-blocking /health probe to spin up sleeping Render free-tier instances
        if (typeof fetch === 'function' && url.startsWith('http')) {
            const healthUrl = url.replace(/\/+$/, '') + '/health';
            try {
                fetch(healthUrl, { mode: 'no-cors' }).catch(() => {});
            } catch {
                // Ignore background fetch failure
            }
        }

        const signalingTransport = import.meta.env.VITE_SIGNALING_TRANSPORT;
        const useCloudflare = shouldUseCloudflareSocket(url, signalingTransport);
        const newSocket = useCloudflare ? createCloudflareSocket(url) : io(url);

        const onUpgrade = (transport) => {
            setTransportName(transport.name);
        };

        const onPacket = () => {
            lastConnectedAtRef.current = Date.now();
        };

        newSocket.on('connect', () => {
            console.log('Connected to signaling server', newSocket.id);
            const now = Date.now();
            hasConnectedOnceRef.current = true;
            lastConnectedAtRef.current = now;
            setHasConnectedOnce(true);
            setLastConnectedAt(now);
            setIsConnected(true);
            setIsReconnecting(false);
            setMyId(newSocket.id);
            setTransportName(newSocket.io.engine.transport.name);

            newSocket.io.engine.off('upgrade', onUpgrade);
            newSocket.io.engine.on('upgrade', onUpgrade);
            newSocket.io.engine.off('packet', onPacket);
            newSocket.io.engine.on('packet', onPacket);
        });

        newSocket.on('connect_error', () => {
            setIsReconnecting(true);
            setTransportName('reconnecting');
        });

        newSocket.on('disconnect', () => {
            console.log('Disconnected from signaling server');
            if (hasConnectedOnceRef.current && lastConnectedAtRef.current > 0) {
                setLastConnectedAt(lastConnectedAtRef.current);
            }
            setIsConnected(false);
            setIsReconnecting(true); // Mark as trying to reconnect
            setConnectionStartTime(Date.now()); // Reset timer on disconnect to track reconnection time
            setPeers([]);
            setTransportName('disconnected');
        });

        newSocket.on('users-update', (users) => {
            lastConnectedAtRef.current = Date.now();
            // Filter out self
            setPeers(users.filter(u => u.id !== newSocket.id));
        });

        newSocket.on('debug-state', (payload) => {
            lastConnectedAtRef.current = Date.now();
            setServerDebug({
                publicIp: payload?.publicIp || null,
                networkFingerprints: Array.isArray(payload?.networkFingerprints) ? payload.networkFingerprints : [],
                deviceId: payload?.deviceId || null,
                roomCode: payload?.roomCode || null,
                visiblePeers: Array.isArray(payload?.visiblePeers) ? payload.visiblePeers : []
            });
        });

        const handleForegroundReconnect = () => {
            if (typeof document !== 'undefined' && document.hidden) {
                return;
            }
            if (!newSocket.connected) {
                try {
                    newSocket.connect?.();
                } catch {
                    // ignore
                }
            }
        };

        if (typeof window !== 'undefined') {
            window.addEventListener('focus', handleForegroundReconnect);
        }
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleForegroundReconnect);
        }

        setSocket(newSocket);

        return () => {
            if (typeof window !== 'undefined') {
                window.removeEventListener('focus', handleForegroundReconnect);
            }
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleForegroundReconnect);
            }
            try {
                newSocket.io?.engine?.off('upgrade', onUpgrade);
                newSocket.io?.engine?.off('packet', onPacket);
            } catch {
                // ignore
            }
            newSocket.off('connect');
            newSocket.off('connect_error');
            newSocket.off('disconnect');
            newSocket.off('users-update');
            newSocket.off('debug-state');
            newSocket.disconnect();
        };
    }, []); // Only run once on mount (connection logic)

    // Join immediately when the connection comes up, then debounce updates so
    // typing a new display name does not spam the server on every keystroke.
    useEffect(() => {
        if (!socket || !isConnected) {
            joinedThisConnectionRef.current = false;
            return;
        }

        if (!joinedThisConnectionRef.current) {
            joinedThisConnectionRef.current = true;
            socket.emit('join', {
                name: displayName,
                networkFingerprints,
                deviceId,
                roomCode: roomCode ?? null
            });
            return;
        }

        const timer = window.setTimeout(() => {
            socket.emit('join', {
                name: displayName,
                networkFingerprints,
                deviceId,
                roomCode: roomCode ?? null
            });
        }, 400);

        return () => window.clearTimeout(timer);
    }, [deviceId, displayName, socket, isConnected, networkFingerprints, roomCode]);

    return {
        socket,
        peers,
        isConnected,
        isReconnecting,
        connectionStartTime,
        hasConnectedOnce,
        lastConnectedAt,
        myId,
        roomCode,
        joinRoom,
        leaveRoom,
        debugInfo: {
            deviceId,
            serverUrl,
            transportName,
            localNetworkFingerprints: networkFingerprints,
            roomCode,
            serverDebug,
            userAgent: navigator.userAgent
        }
    };
}
