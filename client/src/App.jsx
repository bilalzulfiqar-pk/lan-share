import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
// eslint-disable-next-line no-unused-vars
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import './App.css';
import {
  useSignaling,
  SHOW_SERVER_WAKEUP_BANNER,
  WAKEUP_RECONNECT_GAP_MS,
  computeServerStatusMessage,
  resolvePendingOutboundPeer,
} from './hooks/useSignaling';
import { useWebRTC } from './hooks/useWebRTC';
import { DeviceList } from './components/DeviceList';
import { HistoryPanel } from './components/HistoryPanel';
import { ChatPanel } from './components/ChatPanel';
import { QrPopup } from './components/QrPopup';
import { Header } from './components/Header';
import { RoomModal } from './components/RoomModal';
import { HotspotGuideModal } from './components/HotspotGuideModal';
import { ConnectionModeBadge } from './components/ConnectionModeBadge';
import { copyText } from './lib/clipboard';
import { computeThemeMenuPosition } from './lib/themeMenuPosition';
import { playNotificationBlip } from './lib/sound';
import {
  requestNotificationPermission,
  showNotification,
  areNotificationsSupported,
  getNotificationPermission,
} from './lib/notifications';

const THEMES = [
  {
    id: 'ocean',
    name: 'Ocean',
    light: { primary: '#2454d6', accent: '#3b82f6', strong: '#2454d6' },
    dark:  { primary: '#60a5fa', accent: '#3b82f6', strong: '#1d47b8' },
  },
  {
    id: 'forest',
    name: 'Forest',
    light: { primary: '#059669', accent: '#10b981', strong: '#059669' },
    dark:  { primary: '#34d399', accent: '#10b981', strong: '#047a56' },
  },
  {
    id: 'rose',
    name: 'Rose',
    light: { primary: '#e11d48', accent: '#f43f5e', strong: '#e11d48' },
    dark:  { primary: '#fb7185', accent: '#f43f5e', strong: '#be123c' },
  },
  {
    id: 'neon',
    name: 'Neon',
    light: { primary: '#c026d3', accent: '#e879f9', strong: '#c026d3' },
    dark:  { primary: '#e879f9', accent: '#e879f9', strong: '#a21caf' },
  },
];

const DEFAULT_THEME = 'ocean-light';
const STORAGE_KEY = 'lan-share-theme';
const CHAT_STORAGE_KEY = 'lan-share-chat';
const CHAT_HISTORY_LIMIT = 200;
const NOTIFY_STORAGE_KEY = 'lan-share-notify-enabled';

function updateFavicon(themeKey) {
  const [themeId, mode] = themeKey.split('-');
  const theme = THEMES.find((t) => t.id === themeId);
  if (!theme) return;
  // Per-mode "strong" brand color (--primary-strong): deep in light, a deeper
  // shade in dark, so the favicon matches the header tile/buttons in each mode.
  const color = theme[mode]?.strong || theme.light.primary;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.59 16.11a6 6 0 0 1 6.82 0"/></svg>`;
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  let link = document.querySelector("link[rel='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    document.head.appendChild(link);
  }
  if (link.href && link.href.startsWith('blob:')) {
    URL.revokeObjectURL(link.href);
  }
  link.href = url;
}

function App() {
  const [displayName, setDisplayName] = useState(
    () => localStorage.getItem('lan-share-name') || 'Device ' + Math.floor(Math.random() * 1000)
  );

  const [theme, setTheme] = useState(
    () => {
      const saved = localStorage.getItem(STORAGE_KEY);
      // Migrate old 'light' / 'dark' values
      if (saved === 'light' || saved === 'dark') return DEFAULT_THEME;
      return saved || DEFAULT_THEME;
    }
  );
  const [showThemeMenu, setShowThemeMenu] = useState(false);

  const {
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
    debugInfo
  } = useSignaling(displayName);

  const getPeerName = useCallback((peerId) => {
    if (!peerId) return 'Unknown';
    if (peerId === myId) return 'Me';
    const peer = peers.find((p) => p.id === peerId);
    return peer?.name || peerId.slice(0, 8) + '…';
  }, [peers, myId]);

  const [notifyEnabled, setNotifyEnabled] = useState(() => localStorage.getItem(NOTIFY_STORAGE_KEY) === 'true');

  useEffect(() => {
    localStorage.setItem(NOTIFY_STORAGE_KEY, notifyEnabled ? 'true' : 'false');
  }, [notifyEnabled]);

  const unreadAlertsRef = useRef(0);
  const baseTitleRef = useRef('');

  useEffect(() => {
    if (typeof document !== 'undefined') {
      baseTitleRef.current = document.title || 'LAN Share';
    }

    const clearAlertBadge = () => {
      unreadAlertsRef.current = 0;
      if (typeof document !== 'undefined' && baseTitleRef.current) {
        document.title = baseTitleRef.current;
      }
    };

    window.addEventListener('focus', clearAlertBadge);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        clearAlertBadge();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.removeEventListener('focus', clearAlertBadge);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const announceEvent = useCallback((title, body, { playSound = true, tag } = {}) => {
    if (!notifyEnabled) return;

    if (playSound) {
      playNotificationBlip();
    }

    const isBackgrounded = typeof document !== 'undefined' && (
      document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())
    );

    if (isBackgrounded) {
      unreadAlertsRef.current += 1;
      const count = unreadAlertsRef.current;
      const cleanBase = (baseTitleRef.current || document.title || 'LAN Share').replace(/^\(\d+\)\s*/, '');
      baseTitleRef.current = cleanBase;
      document.title = `(${count}) ${cleanBase}`;

      showNotification(title, {
        body,
        tag: tag || `lan-share-${Date.now()}`
      });
    }
  }, [notifyEnabled]);

  const handleNotifyToggle = useCallback(async () => {
    if (!notifyEnabled) {
      // 1. Synchronously unlock Web Audio & play blip on the EXACT tick of the user gesture
      setNotifyEnabled(true);
      playNotificationBlip();

      // 2. Afterwards, query or prompt for OS notification permission asynchronously
      let permission = 'denied';
      if (areNotificationsSupported()) {
        permission = getNotificationPermission();
        if (permission === 'default') {
          permission = await requestNotificationPermission();
        }
      }

      // 3. One-time welcome banner if OS permission was granted
      if (permission === 'granted') {
        showNotification('LAN Share Alerts Enabled', {
          body: 'You will be notified when files or messages arrive in the background.',
          tag: 'lan-share-welcome'
        });
      }
      return;
    }
    setNotifyEnabled(false);
  }, [notifyEnabled]);

  // { open, peerId, key, peerName } - the history key and peer metadata are pinned when
  // the chat opens so the panel keeps its connection info during the 380ms slide-out animation.
  const [chatSession, setChatSession] = useState({ open: false, peerId: null, key: null, peerName: '' });
  const [chatByDevice, setChatByDevice] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY)) || {};
    } catch {
      return {};
    }
  });
  const [unreadByDevice, setUnreadByDevice] = useState({});

  const deviceKeyForPeer = useCallback((peerId) => {
    const peer = peers.find((p) => p.id === peerId);
    return peer?.deviceId || peerId;
  }, [peers]);

  const appendChatMessage = useCallback((key, message) => {
    setChatByDevice((prev) => ({
      ...prev,
      [key]: [...(prev[key] || []), message].slice(-CHAT_HISTORY_LIMIT)
    }));
  }, []);

  const handleIncomingChat = useCallback((peerId, message) => {
    const key = deviceKeyForPeer(peerId);
    appendChatMessage(key, {
      id: message.id,
      text: message.text,
      ts: message.ts,
      direction: 'in'
    });

    if (!chatSession.open || chatSession.key !== key) {
      setUnreadByDevice((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }));
      announceEvent(
        `Message from ${getPeerName(peerId)}`,
        message.text.length > 80 ? `${message.text.slice(0, 80)}…` : message.text,
        { tag: `lan-share-chat-${peerId}` }
      );
    } else {
      // Refresh the pinned peerId in case the peer reconnected with a new
      // socket id but the same device.
      const peer = peers.find((p) => p.id === peerId);
      setChatSession((current) => (current.key === key ? { ...current, peerId, peerName: peer?.name || current.peerName } : current));
    }
  }, [announceEvent, appendChatMessage, chatSession.key, chatSession.open, deviceKeyForPeer, getPeerName, peers]);

  const [strictLocalMode, setStrictLocalMode] = useState(
    () => localStorage.getItem('lan-share-strict-local') === 'true'
  );

  useEffect(() => {
    localStorage.setItem('lan-share-strict-local', strictLocalMode ? 'true' : 'false');
  }, [strictLocalMode]);

  const {
    history,
    peerStatus,
    connectionTypes,
    routeNotes,
    connectionRtts,
    error,
    sendFilesOffer,
    requestFile,
    saveReceivedFile,
    cancelTransfer,
    sendChat
  } = useWebRTC(socket, myId, {
    getPeerName,
    getPeerInfo: (peerId) => peers.find((p) => p.id === peerId) || null,
    onChat: handleIncomingChat,
    onNotify: (event) => announceEvent(
      event.title,
      event.body,
      {
        playSound: !event.silent && event.title !== 'Transfer Complete',
        tag: `lan-share-file-${event.fileId || Date.now()}`
      }
    ),
    strictLocalMode,
    soundEnabled: notifyEnabled
  });

  const openChatWithPeer = useCallback((peerId) => {
    const peer = peers.find((p) => p.id === peerId);
    setChatSession({
      open: true,
      peerId,
      key: deviceKeyForPeer(peerId),
      peerName: peer?.name || getPeerName(peerId)
    });
    setUnreadByDevice((prev) => ({ ...prev, [deviceKeyForPeer(peerId)]: 0 }));
  }, [deviceKeyForPeer, getPeerName, peers]);

  const closeChat = useCallback(() => {
    setChatSession((current) => ({ ...current, open: false }));
  }, []);

  // If a chat peer reconnects with a fresh socket id for the same device,
  // update the active chat session's peerId so messaging seamlessly resumes.
  useEffect(() => {
    if (chatSession.open && chatSession.key) {
      const activePeer = peers.find((p) => (p.deviceId && p.deviceId === chatSession.key) || p.id === chatSession.peerId);
      if (activePeer && activePeer.id !== chatSession.peerId) {
        queueMicrotask(() => {
          setChatSession((current) => (current.key === chatSession.key ? {
            ...current,
            peerId: activePeer.id,
            peerName: activePeer.name || current.peerName
          } : current));
        });
      }
    }
  }, [peers, chatSession.key, chatSession.peerId, chatSession.open]);

  const currentChatPeer = chatSession.peerId
    ? peers.find((p) => p.id === chatSession.peerId || (chatSession.key && p.deviceId && p.deviceId === chatSession.key))
    : null;
  const isChatPeerOnline = Boolean(currentChatPeer);
  const activeChatPeerId = currentChatPeer ? currentChatPeer.id : chatSession.peerId;

  const handleSendChat = useCallback((text) => {
    if (!chatSession.peerId || !chatSession.key || !isChatPeerOnline) return;

    appendChatMessage(chatSession.key, {
      id: (crypto.randomUUID ? crypto.randomUUID() : `m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
      text,
      ts: Date.now(),
      direction: 'out'
    });
    sendChat(activeChatPeerId, text);
  }, [activeChatPeerId, appendChatMessage, chatSession.key, chatSession.peerId, isChatPeerOnline, sendChat]);

  useEffect(() => {
    try {
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(chatByDevice));
    } catch {
      // storage full or unavailable - chat history stays in memory
    }
  }, [chatByDevice]);

  const unreadBySocketId = useMemo(() => {
    const map = {};
    peers.forEach((peer) => {
      const count = unreadByDevice[peer.deviceId];
      if (count > 0) {
        map[peer.id] = count;
      }
    });
    return map;
  }, [peers, unreadByDevice]);

  const chatMessages = chatSession.key ? (chatByDevice[chatSession.key] || []) : [];
  const chatStatusLabel = !isChatPeerOnline
    ? 'Peer disconnected · Offline'
    : peerStatus[activeChatPeerId] === 'CONNECTED'
      ? 'Connected · peer-to-peer'
      : peerStatus[activeChatPeerId] === 'CONNECTING'
        ? 'Connecting…'
        : 'Not connected';

  const PEER_SELECTION_GRACE_MS = 12000;
  const [disconnectElapsed, setDisconnectElapsed] = useState(0);
  const visibleElapsedRef = useRef(0);
  const visibleTickStartRef = useRef(null);

  useEffect(() => {
    if (isConnected) {
      visibleElapsedRef.current = 0;
      visibleTickStartRef.current = null;
      const resetTimer = window.setTimeout(() => setDisconnectElapsed(0), 0);
      return () => window.clearTimeout(resetTimer);
    }

    const isVisible = () => typeof document === 'undefined' || !document.hidden;
    const flushVisibleElapsed = () => {
      if (visibleTickStartRef.current !== null) {
        visibleElapsedRef.current += Math.max(0, Date.now() - visibleTickStartRef.current);
        visibleTickStartRef.current = isVisible() ? Date.now() : null;
        setDisconnectElapsed(visibleElapsedRef.current);
      }
    };

    visibleElapsedRef.current = 0;
    visibleTickStartRef.current = isVisible() ? Date.now() : null;
    const initTimer = window.setTimeout(() => setDisconnectElapsed(0), 0);

    const onVisibilityChange = () => {
      if (isVisible()) {
        if (visibleTickStartRef.current === null) {
          visibleTickStartRef.current = Date.now();
        }
      } else {
        flushVisibleElapsed();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const timer = window.setInterval(() => {
      if (isVisible()) {
        if (visibleTickStartRef.current === null) {
          visibleTickStartRef.current = Date.now();
        } else {
          flushVisibleElapsed();
        }
      }
    }, 1000);

    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [isConnected, connectionStartTime]);

  const activeTransferPeerId = useMemo(() => {
    const activeItem = history.find(
      (item) => item.status === 'downloading' || item.status === 'uploading' || item.status === 'offered' || item.status === 'connecting'
    );
    return activeItem?.peerId || null;
  }, [history]);
  const hasActiveTransfer = Boolean(activeTransferPeerId);
  const canShowWakeupHint = SHOW_SERVER_WAKEUP_BANNER && !hasActiveTransfer && (
    !hasConnectedOnce || (lastConnectedAt > 0 && ((connectionStartTime + disconnectElapsed) - lastConnectedAt) > WAKEUP_RECONNECT_GAP_MS)
  );

  const serverStatusMessage = computeServerStatusMessage({
    isConnected,
    disconnectElapsed,
    hasConnectedOnce,
    lastConnectedAt,
    hasActiveTransfer,
    showWakeupBanner: SHOW_SERVER_WAKEUP_BANNER,
    now: connectionStartTime + disconnectElapsed,
  });

  const [selectedDevice, setSelectedDevice] = useState(null);
  const [selectedPeerSnapshot, setSelectedPeerSnapshot] = useState(null);
  const pendingOutboundFilesRef = useRef(null);

  // Preserve selected peer view during brief reconnect blips (~12s grace period)
  useEffect(() => {
    if (selectedDevice && !peers.some((p) => p.id === selectedDevice || (p.deviceId && p.deviceId === selectedDevice))) {
      const timer = window.setTimeout(() => {
        setSelectedDevice((current) => (
          current && !peers.some((p) => p.id === current || (p.deviceId && p.deviceId === current)) ? null : current
        ));
        setSelectedPeerSnapshot((current) => (
          current && !peers.some((p) => p.id === current.peerId || (p.deviceId && p.deviceId === current.deviceId)) ? null : current
        ));
      }, PEER_SELECTION_GRACE_MS);
      return () => window.clearTimeout(timer);
    }
  }, [peers, selectedDevice]);
  const [guidePhase, setGuidePhase] = useState('initial');
  const [showDebugSidebar, setShowDebugSidebar] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dismissedStatusEpisode, setDismissedStatusEpisode] = useState(0);
  const [dismissingEpisode, setDismissingEpisode] = useState(null);
  const [statusExiting, setStatusExiting] = useState(false);
  const [cachedStatusMessage, setCachedStatusMessage] = useState(null);
  const dismissTimerRef = useRef(null);
  const prevConnectedRef = useRef(isConnected);

  if (serverStatusMessage && serverStatusMessage.title !== cachedStatusMessage?.title) {
    setCachedStatusMessage(serverStatusMessage);
  }

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) {
        window.clearTimeout(dismissTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const wasDisconnected = !prevConnectedRef.current;
    prevConnectedRef.current = isConnected;

    if (wasDisconnected && isConnected && cachedStatusMessage && dismissedStatusEpisode !== connectionStartTime) {
      let exitTimer;
      const startTimer = window.setTimeout(() => {
        setStatusExiting(true);
        exitTimer = window.setTimeout(() => {
          setStatusExiting(false);
        }, 150);
      }, 0);

      return () => {
        window.clearTimeout(startTimer);
        if (exitTimer) window.clearTimeout(exitTimer);
      };
    }
  }, [isConnected, cachedStatusMessage, dismissedStatusEpisode, connectionStartTime]);

  const handleDismissServerStatus = useCallback(() => {
    setDismissingEpisode(connectionStartTime);
    if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
    dismissTimerRef.current = window.setTimeout(() => {
      setDismissedStatusEpisode(connectionStartTime);
      setDismissingEpisode(null);
      dismissTimerRef.current = null;
    }, 150);
  }, [connectionStartTime]);

  const isStatusDismissing = statusExiting || (dismissingEpisode === connectionStartTime);
  const isStatusVisible = (serverStatusMessage && !isConnected && dismissedStatusEpisode !== connectionStartTime) || isStatusDismissing;
  const activeStatusMessage = serverStatusMessage || cachedStatusMessage;
  const [dismissedError, setDismissedError] = useState(null);
  const [showQrPopup, setShowQrPopup] = useState(false);
  const [showRoomModal, setShowRoomModal] = useState(false);
  const [showHotspotModal, setShowHotspotModal] = useState(false);
  const [isWindowDragActive, setIsWindowDragActive] = useState(false);
  const reduceMotion = useReducedMotion();

  const themePickerRef = useRef(null);
  const themeMenuRef = useRef(null);
  const themeButtonRef = useRef(null);
  const [menuStyle, setMenuStyle] = useState({ top: 0, left: 0 });

  useEffect(() => {
    localStorage.setItem('lan-share-name', displayName);
  }, [displayName]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);
    updateFavicon(theme);

    const bgColor = getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim();
    if (bgColor) {
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bgColor);
    }
  }, [theme]);

  const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

  useIsomorphicLayoutEffect(() => {
    if (!showThemeMenu) return;
    const updatePos = () => {
      const anchor = (themeButtonRef.current && themeButtonRef.current.offsetParent !== null)
        ? themeButtonRef.current
        : (document.querySelector('.header-more-btn') || themeButtonRef.current);
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const viewportWidth = document.documentElement?.clientWidth || window.innerWidth;
      const viewportHeight = window.innerHeight;
      const menuEl = themeMenuRef.current;
      const menuWidth = menuEl?.offsetWidth || Math.min(320, viewportWidth - 16);
      const menuHeight = menuEl?.offsetHeight || Math.min(viewportHeight * 0.7, 420);
      setMenuStyle(computeThemeMenuPosition({
        anchorRect: rect,
        menuWidth,
        menuHeight,
        viewportWidth,
        viewportHeight,
      }));
    };
    updatePos();
    const onDown = (e) => {
      if (
        (!themePickerRef.current || !themePickerRef.current.contains(e.target)) &&
        !themeMenuRef.current?.contains(e.target)
      ) {
        setShowThemeMenu(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setShowThemeMenu(false);
    };
    const onScroll = () => {
      const anchor = (themeButtonRef.current && themeButtonRef.current.offsetParent !== null)
        ? themeButtonRef.current
        : (document.querySelector('.header-more-btn') || themeButtonRef.current);
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        setShowThemeMenu(false);
      } else {
        updatePos();
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', updatePos);
    window.visualViewport?.addEventListener('resize', updatePos);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', updatePos);
      window.visualViewport?.removeEventListener('resize', updatePos);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [showThemeMenu]);

  if ((peers.length > 0 || roomCode) && guidePhase !== 'dismissed') {
    setGuidePhase('dismissed');
  }

  useEffect(() => {
    const fadeTimer = setTimeout(() => {
      setGuidePhase((prev) => (prev === 'initial' ? 'quiet' : prev));
    }, 4000);

    const roomTimer = setTimeout(() => {
      setGuidePhase((prev) => (prev === 'quiet' ? 'room' : prev));
    }, 8000);

    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(roomTimer);
    };
  }, []);

  const isGuideVisible = (guidePhase === 'initial' || guidePhase === 'room') && peers.length === 0 && !roomCode;

  const currentTheme = THEMES.find((t) => t.id === theme.split('-')[0]) || THEMES[0];
  const currentMode = theme.endsWith('-dark') ? 'dark' : 'light';
  const currentSwatch = currentTheme[currentMode];

  const handleThemeChange = (themeId, mode) => {
    setTheme(`${themeId}-${mode}`);
    setShowThemeMenu(false);
  };

  const handleNameChange = (e) => {
    setDisplayName(e.target.value);
  };

  const handleDeviceToggle = useCallback((id) => {
    const peer = peers.find((p) => p.id === id || (p.deviceId && p.deviceId === id));
    const targetKey = peer?.deviceId || id;
    setSelectedDevice((prev) => {
      const prevPeer = peers.find((p) => p.id === prev || (p.deviceId && p.deviceId === prev));
      const prevKey = prevPeer?.deviceId || prev;
      if (prevKey === targetKey) {
        setSelectedPeerSnapshot(null);
        return null;
      }
      if (peer) {
        setSelectedPeerSnapshot({ peerId: peer.id, deviceId: peer.deviceId || null, name: peer.name });
      }
      return targetKey;
    });
  }, [peers]);

  const toggleDebugSidebar = () => {
    setShowDebugSidebar((prev) => !prev);
  };

  const activePeer = useMemo(() => {
    if (!selectedDevice) return null;
    return peers.find((p) => p.id === selectedDevice || (p.deviceId && p.deviceId === selectedDevice)) || null;
  }, [peers, selectedDevice]);

  useEffect(() => {
    if (activePeer && (selectedPeerSnapshot?.peerId !== activePeer.id || selectedPeerSnapshot?.name !== activePeer.name)) {
      queueMicrotask(() => {
        setSelectedPeerSnapshot({
          peerId: activePeer.id,
          deviceId: activePeer.deviceId || null,
          name: activePeer.name,
        });
      });
    }
  }, [activePeer, selectedPeerSnapshot]);

  const activeSelectedDevice = activePeer ? activePeer.id : null;
  const displayedSelectedPeer = activePeer || (selectedDevice && selectedPeerSnapshot ? {
    id: selectedPeerSnapshot.peerId,
    deviceId: selectedPeerSnapshot.deviceId,
    name: selectedPeerSnapshot.name,
  } : null);
  const popupSelectedPeerId = displayedSelectedPeer ? displayedSelectedPeer.id : null;

  // Connection mode badge display approach:
  // - Set to true for Approach A (always-visible standby badge: "Ready to connect").
  // - Set to false for Approach B (hide badge until a transfer or chat connection is established).
  const SHOW_STANDBY_CONNECTION_BADGE = true;

  const activeSelectedMode = (
    activeSelectedDevice &&
    peerStatus[activeSelectedDevice] === 'CONNECTED' &&
    connectionTypes[activeSelectedDevice] &&
    connectionTypes[activeSelectedDevice] !== 'unknown'
  ) ? connectionTypes[activeSelectedDevice] : (SHOW_STANDBY_CONNECTION_BADGE && activeSelectedDevice ? 'unknown' : null);

  const debugPeerId = activeSelectedDevice || activeTransferPeerId;

  const onFileSelected = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    if (isConnected && activeSelectedDevice) {
      sendFilesOffer(activeSelectedDevice, files);
      return;
    }

    const targetPeerId = activeSelectedDevice || selectedPeerSnapshot?.peerId || selectedDevice;
    const targetDeviceId = activePeer?.deviceId || selectedPeerSnapshot?.deviceId || (selectedDevice && selectedDevice !== targetPeerId ? selectedDevice : null);

    if (targetPeerId || targetDeviceId) {
      pendingOutboundFilesRef.current = {
        files,
        targetPeerId: targetPeerId || null,
        targetDeviceId: targetDeviceId || null,
        queuedAt: Date.now(),
      };
    }
  };

  // Automatically flush queued outbound files once signaling reconnects and the peer reappears
  useEffect(() => {
    const pending = pendingOutboundFilesRef.current;
    if (!pending) return;

    const { expired, peer } = resolvePendingOutboundPeer(pending, peers);
    if (expired) {
      pendingOutboundFilesRef.current = null;
      return;
    }

    if (isConnected && peer) {
      pendingOutboundFilesRef.current = null;
      sendFilesOffer(peer.id, pending.files);
    }
  }, [isConnected, peers, sendFilesOffer]);

  // Page-level drag & drop: dropping files anywhere sends them to the
  // selected device (or the only visible peer).
  const dragDropTarget = activeSelectedDevice || (peers.length === 1 ? peers[0].id : null);

  useEffect(() => {
    let dragDepth = 0;

    const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');

    const onDragEnter = (event) => {
      if (!hasFiles(event)) return;
      dragDepth += 1;
      setIsWindowDragActive(true);
    };

    const onDragOver = (event) => {
      if (hasFiles(event)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }
    };

    const onDragLeave = (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        setIsWindowDragActive(false);
      }
    };

    const onDrop = (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      setIsWindowDragActive(false);

      const files = Array.from(event.dataTransfer?.files || []);
      if (files.length > 0 && dragDropTarget) {
        sendFilesOffer(dragDropTarget, files);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [dragDropTarget, sendFilesOffer]);

  const handleCopyId = async () => {
    if (!debugInfo.deviceId) return;
    const succeeded = await copyText(debugInfo.deviceId);
    if (succeeded) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }
  };

  const handleOpenHotspotGuide = useCallback(() => {
    setShowHotspotModal(true);
  }, []);

  const handleSaveFile = useCallback((fileId) => {
    const item = history.find((entry) => entry.id === fileId);
    saveReceivedFile(fileId, item?.fileName);
  }, [history, saveReceivedFile]);

  const handleDropFiles = useCallback((peerId, files) => {
    sendFilesOffer(peerId, files);
  }, [sendFilesOffer]);

  return (
    <div className="app-container">
      <Header
        isConnected={isConnected}
        displayName={displayName}
        onNameChange={handleNameChange}
        deviceId={debugInfo.deviceId}
        themePickerRef={themePickerRef}
        themeButtonRef={themeButtonRef}
        showThemeMenu={showThemeMenu}
        setShowThemeMenu={setShowThemeMenu}
        currentTheme={currentTheme}
        currentMode={currentMode}
        currentSwatch={currentSwatch}
        showQrPopup={showQrPopup}
        setShowQrPopup={setShowQrPopup}
        notifyEnabled={notifyEnabled}
        handleNotifyToggle={handleNotifyToggle}
        showDebugSidebar={showDebugSidebar}
        toggleDebugSidebar={toggleDebugSidebar}
        roomCode={roomCode}
        onOpenRoomModal={() => setShowRoomModal(true)}
      />

      {isStatusVisible && activeStatusMessage && (
        <div
          className={`server-status-popup ${activeStatusMessage.type}${isStatusDismissing ? ' is-dismissing' : ''}`}
          role="status"
          aria-live="polite"
        >
          <div className="server-status-icon">
            {activeStatusMessage.type === 'warning' ? (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="server-status-loader" aria-hidden="true">
                <path d="M12 2v4" />
                <path d="m16.2 7.8 2.9-2.9" />
                <path d="M18 12h4" />
                <path d="m16.2 16.2 2.9 2.9" />
                <path d="M12 18v4" />
                <path d="m4.9 19.1 2.9-2.9" />
                <path d="M2 12h4" />
                <path d="m4.9 4.9 2.9 2.9" />
              </svg>
            ) : (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            )}
          </div>
          <div className="server-status-content">
            <h3>{activeStatusMessage.title}</h3>
            <p>{activeStatusMessage.description}</p>
          </div>
          <button
            className="server-status-dismiss"
            onClick={handleDismissServerStatus}
            title="Dismiss"
            aria-label="Dismiss server status message"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      )}

      {error && error !== dismissedError && (
        <div className="global-error-banner" role="alert">
          <span>{error}</span>
          {(error.includes('Isolation') || error.includes('hotspot') || error.includes('150 MB') || error.includes('cloud relay')) && (
            <button
              type="button"
              className="btn-hotspot-guide"
              onClick={() => setShowHotspotModal(true)}
              data-testid="error-banner-hotspot-btn"
            >
              View Mobile Hotspot Guide
            </button>
          )}
          <button
            className="error-banner-dismiss"
            onClick={() => setDismissedError(error)}
            title="Dismiss"
            aria-label="Dismiss error message"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      )}

      <div
        className={`theme-menu ${showThemeMenu ? 'is-open' : ''}`}
        style={menuStyle}
        ref={themeMenuRef}
        role="menu"
        aria-hidden={!showThemeMenu}
      >
            <div className="theme-menu-header">
              <span>Theme</span>
            </div>
            <div className="theme-menu-list">
              {THEMES.map((t) => {
                const tLight = t.light;
                const tDark = t.dark;
                const isCurrent = t.id === currentTheme.id;
                return (
                  <div key={t.id} className="theme-menu-item" role="group" aria-label={`${t.name} theme`}>
                    <div
                      className="theme-menu-swatch"
                      style={{ background: currentMode === 'light' ? tLight.primary : tDark.primary }}
                      aria-hidden="true"
                    />
                    <div className="theme-menu-info">
                      <span className="theme-menu-name">{t.name}</span>
                      <span className="theme-menu-tokens">
                        {(currentMode === 'light' ? tLight : tDark).primary}
                      </span>
                    </div>
                    <div className="theme-menu-modes" role="group" aria-label="Mode">
                      <button
                        type="button"
                        className={`theme-menu-mode ${isCurrent && currentMode === 'light' ? 'is-active' : ''}`}
                        onClick={() => handleThemeChange(t.id, 'light')}
                        aria-pressed={isCurrent && currentMode === 'light'}
                        aria-label={`${t.name} light`}
                      >
                        Light
                      </button>
                      <button
                        type="button"
                        className={`theme-menu-mode ${isCurrent && currentMode === 'dark' ? 'is-active' : ''}`}
                        onClick={() => handleThemeChange(t.id, 'dark')}
                        aria-pressed={isCurrent && currentMode === 'dark'}
                        aria-label={`${t.name} dark`}
                      >
                        Dark
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
      </div>

      <div
        className={`debug-sidebar-backdrop ${showDebugSidebar ? 'is-visible' : ''}`}
        aria-hidden={!showDebugSidebar}
        onClick={() => setShowDebugSidebar(false)}
      />
      <aside
        className={`debug-sidebar ${showDebugSidebar ? 'is-open' : ''}`}
        role="dialog"
        aria-label="Debug details"
        aria-hidden={!showDebugSidebar}
      >
        <div className="debug-sidebar-header">
          <div className="debug-sidebar-header-meta">
            <h3>Debug details</h3>
                  <p>Temporary diagnostics for discovery and WebRTC.</p>
                </div>
                <button
                  className="btn-icon"
                  onClick={() => setShowDebugSidebar(false)}
                  title="Close debug panel"
                  aria-label="Close debug panel"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </div>

              <div className="debug-sidebar-section">
                <h4>Network</h4>
                <div className="debug-grid">
                  <div className="debug-label">Server URL</div>
                  <div className="debug-value">{debugInfo.serverUrl || 'Unavailable'}</div>
                  <div className="debug-label">Server public IP</div>
                  <div className="debug-value">{debugInfo.serverDebug.publicIp || 'Unavailable'}</div>
                  <div className="debug-label">Detected fingerprints</div>
                  <div className="debug-value">
                    {debugInfo.localNetworkFingerprints.length > 0
                      ? debugInfo.localNetworkFingerprints.join(', ')
                      : 'None detected'}
                  </div>
                  <div className="debug-label">Server fingerprints</div>
                  <div className="debug-value">
                    {debugInfo.serverDebug.networkFingerprints.length > 0
                      ? debugInfo.serverDebug.networkFingerprints.join(', ')
                      : 'None reported'}
                  </div>
                </div>
              </div>

              <div className="debug-sidebar-section">
                <h4>Session</h4>
                <div className="debug-grid">
                  <div className="debug-label">Socket ID</div>
                  <div className="debug-value">{myId || 'Pending'}</div>
                  <div className="debug-label">Device ID</div>
                  <div className="debug-value">
                    <div className="debug-value-row">
                      <span>{debugInfo.deviceId || 'Unavailable'}</span>
                      {debugInfo.deviceId && (
                        <button className="debug-copy" onClick={handleCopyId}>
                          {copied ? 'Copied' : 'Copy'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="debug-label">Transport</div>
                  <div className="debug-value">{debugInfo.transportName}</div>
                  <div className="debug-label">WebRTC</div>
                  <div className="debug-value">
                    {debugPeerId ? (
                      <span>
                        {peerStatus[debugPeerId] || 'IDLE'}
                        {peerStatus[debugPeerId] === 'CONNECTED' && connectionTypes[debugPeerId] && connectionTypes[debugPeerId] !== 'unknown' ? (
                          <>
                            {' · '}
                            <span className={`conn-type-badge ${connectionTypes[debugPeerId]}`}>
                              {connectionTypes[debugPeerId]}
                            </span>
                            {connectionRtts[debugPeerId] !== undefined && connectionRtts[debugPeerId] !== null ? (
                              <span className="debug-rtt"> (~{connectionRtts[debugPeerId]} ms)</span>
                            ) : null}
                          </>
                        ) : null}
                      </span>
                    ) : (
                      `${Object.values(peerStatus).filter((s) => s !== 'DISCONNECTED').length} active session(s)`
                    )}
                  </div>
                  <div className="debug-label">Selected</div>
                  <div className="debug-value">
                    {activeSelectedDevice
                      ? getPeerName(activeSelectedDevice)
                      : (activeTransferPeerId ? `${getPeerName(activeTransferPeerId)} (Transferring)` : 'None selected')}
                  </div>
                </div>
              </div>

              <div className="debug-sidebar-section">
                <h4>Relay & Privacy Policy</h4>
                <div className="debug-grid">
                  <div className="debug-label">Strict Local</div>
                  <div className="debug-value">
                    <button
                      type="button"
                      className={`btn btn-sm ${strictLocalMode ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setStrictLocalMode((prev) => !prev)}
                      aria-pressed={strictLocalMode}
                      data-testid="strict-local-toggle"
                    >
                      {strictLocalMode ? 'Enabled (No Relay)' : 'Disabled'}
                    </button>
                  </div>
                  <div className="debug-label">Hotspot Guide</div>
                  <div className="debug-value">
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      onClick={() => setShowHotspotModal(true)}
                    >
                      Open Guide
                    </button>
                  </div>
                </div>
              </div>

              <div className="debug-sidebar-section">
                <h4>Visible peers</h4>
                {debugInfo.serverDebug.visiblePeers.length === 0 ? (
                  <p className="debug-empty">No peers visible from the server perspective.</p>
                ) : (
                  <div className="debug-list">
                    {debugInfo.serverDebug.visiblePeers.map((peer) => (
                      <div key={peer.id} className="debug-list-item">
                        <strong>{peer.name || 'Unnamed device'}</strong>
                        <span>{peer.id}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="debug-sidebar-section">
                <h4>Browser</h4>
                <p className="debug-user-agent">{debugInfo.userAgent}</p>
              </div>
      </aside>

      <QrPopup
        open={showQrPopup}
        url={typeof window !== 'undefined' ? window.location.href : ''}
        onClose={() => setShowQrPopup(false)}
        reduceMotion={reduceMotion}
      />

      <RoomModal
        open={showRoomModal}
        onClose={() => setShowRoomModal(false)}
        roomCode={roomCode}
        onJoinRoom={(code) => joinRoom(code)}
        onLeaveRoom={() => leaveRoom()}
        reduceMotion={reduceMotion}
      />

      <HotspotGuideModal
        open={showHotspotModal}
        onClose={() => setShowHotspotModal(false)}
        reduceMotion={reduceMotion}
      />

      {isWindowDragActive && (
        <div className="drop-overlay" role="status" aria-live="polite">
          <div className="drop-overlay-card">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <h3>{dragDropTarget ? `Drop to send to ${getPeerName(dragDropTarget)}` : 'Pick a device first'}</h3>
            <p>
              {dragDropTarget
                ? 'Files stream directly between devices.'
                : 'Click a device on the radar, then drop the files.'}
            </p>
          </div>
        </div>
      )}

      <ChatPanel
        open={Boolean(chatSession.open)}
        peerName={chatSession.peerName || (chatSession.peerId ? getPeerName(chatSession.peerId) : '')}
        connectionLabel={chatStatusLabel}
        messages={chatMessages}
        onSend={handleSendChat}
        onClose={closeChat}
        reduceMotion={reduceMotion}
        isPeerOnline={isChatPeerOnline}
      />

      <div className="main-layout">
        <div className="radar-section">
          <div className={`guide-text ${isGuideVisible ? 'is-visible' : ''}`}>
            <h2>
              {guidePhase === 'room' ? 'Not seeing your device?' : 'Look for devices nearby'}
            </h2>
            <p>
              {guidePhase === 'room' ? (
                <>
                  If devices are on different Wi-Fi or mobile data,{' '}
                  <button
                    type="button"
                    className="guide-room-action"
                    onClick={() => setShowRoomModal(true)}
                  >
                    create a room to start sharing
                  </button>
                  .
                </>
              ) : (
                'Devices on your local network will pop up on the radar.'
              )}
            </p>
          </div>

          <DeviceList
            devices={peers}
            onToggle={handleDeviceToggle}
            onToogle={handleDeviceToggle}
            selectedDevice={activeSelectedDevice}
            unreadCounts={unreadBySocketId}
            onDropFiles={handleDropFiles}
            isConnected={isConnected}
            isReconnecting={isReconnecting}
            disconnectElapsed={disconnectElapsed}
            canShowWakeupHint={canShowWakeupHint}
          />

          <input
            type="file"
            id="fileInput"
            multiple
            onChange={onFileSelected}
            className="visually-hidden-input"
            aria-label="Select files to send"
          />

          <AnimatePresence>
            {popupSelectedPeerId && (
              <motion.div
                key="file-selection-popup"
                className="file-selection-popup"
                initial={reduceMotion ? false : { opacity: 0, y: 12, x: '-50%' }}
                animate={{
                  opacity: 1,
                  y: 0,
                  x: '-50%',
                  transition: reduceMotion ? { duration: 0 } : { duration: 0.26, ease: [0.25, 1, 0.5, 1] }
                }}
                exit={reduceMotion ? { opacity: 0 } : {
                  opacity: 0,
                  y: 8,
                  x: '-50%',
                  transition: { duration: 0.18, ease: [0.4, 0, 1, 1] }
                }}
              >
                <div className="file-selection-popup-label">
                  <div className="file-selection-popup-title">
                    <span>Send to</span>
                    <strong>{displayedSelectedPeer?.name || getPeerName(popupSelectedPeerId)}</strong>
                  </div>
                  <AnimatePresence>
                    {activeSelectedMode && (
                      <motion.div
                        key="file-selection-mode-badge"
                        initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -2 }}
                        transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                      >
                        <ConnectionModeBadge
                          mode={activeSelectedMode}
                          routeNote={activeSelectedDevice ? routeNotes[activeSelectedDevice] : null}
                          rttMs={activeSelectedDevice && connectionRtts[activeSelectedDevice] !== undefined ? connectionRtts[activeSelectedDevice] : null}
                          className="file-selection-mode-badge"
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                <div className="file-selection-actions">
                  <label htmlFor="fileInput" className="btn btn-primary no-glow">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="17 8 12 3 7 8" />
                      <line x1="12" y1="3" x2="12" y2="15" />
                    </svg>
                    Select files
                  </label>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => openChatWithPeer(activeSelectedDevice || popupSelectedPeerId)}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    </svg>
                    Chat
                  </button>
                </div>
              {/* <span className="file-selection-hint">Any size · streamed directly between devices</span> */}
                <button
                  onClick={() => {
                    pendingOutboundFilesRef.current = null;
                    setSelectedPeerSnapshot(null);
                    setSelectedDevice(null);
                  }}
                  className="cancel-selection-link"
                >
                  Cancel selection
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="history-section">
          <div className="section-header">
            <h2 className="section-title">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
              Transfer history
            </h2>
            <span className="section-count">{history.length} {history.length === 1 ? 'item' : 'items'}</span>
          </div>
          <HistoryPanel
            history={history}
            onRequest={requestFile}
            onSave={handleSaveFile}
            onCancel={cancelTransfer}
            getPeerName={getPeerName}
            onOpenHotspotGuide={handleOpenHotspotGuide}
            peers={peers}
          />
        </div>
      </div>
    </div>
  );
}

export default App;
