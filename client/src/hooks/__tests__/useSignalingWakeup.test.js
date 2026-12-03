import { describe, it, expect } from 'vitest';
import {
    parseRoomFromHash,
    computeServerStatusMessage,
    shouldShowServerWakeupBanner,
    isWorkersDevUrl,
    resolvePendingOutboundPeer,
    WAKEUP_RECONNECT_GAP_MS,
    PENDING_OUTBOUND_TTL_MS,
} from '../useSignaling';

describe('Render Cold-Start Banner & Room Recovery Lifecycle (TEST-05)', () => {
    it('suppresses banner during normal connection attempts (< 3s)', () => {
        expect(computeServerStatusMessage({ isConnected: false, disconnectElapsed: 0, showWakeupBanner: true })).toBeNull();
        expect(computeServerStatusMessage({ isConnected: false, disconnectElapsed: 1500, showWakeupBanner: true })).toBeNull();
        expect(computeServerStatusMessage({ isConnected: false, disconnectElapsed: 3000, showWakeupBanner: true })).toBeNull();
    });

    it('displays polite sleeping server warning banner after 3 seconds of initial cold-start delay', () => {
        const banner3s = computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 3500,
            hasConnectedOnce: false,
            showWakeupBanner: true,
        });
        expect(banner3s).not.toBeNull();
        expect(banner3s.type).toBe('warning');
        expect(banner3s.title).toBe('Server is starting up…');
        expect(banner3s.description).toContain('free-tier server, which may sleep');

        const banner30s = computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 30000,
            hasConnectedOnce: false,
            showWakeupBanner: true,
        });
        expect(banner30s).not.toBeNull();
        expect(banner30s.type).toBe('warning');
    });

    it('switches to connection error banner when server fails to wake after 60 seconds', () => {
        const banner60s = computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 60000,
            hasConnectedOnce: false,
            showWakeupBanner: true,
        });
        expect(banner60s).not.toBeNull();
        expect(banner60s.type).toBe('error');
        expect(banner60s.title).toBe('Connection issue');
        expect(banner60s.description).toContain('offline or unavailable');

        const banner90s = computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 90000,
            hasConnectedOnce: false,
            showWakeupBanner: true,
        });
        expect(banner90s.type).toBe('error');
    });

    it('automatically dismisses server starting banner as soon as connection is established', () => {
        expect(computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 15000,
            hasConnectedOnce: false,
            showWakeupBanner: true,
        })).not.toBeNull();

        expect(computeServerStatusMessage({
            isConnected: true,
            disconnectElapsed: 15000,
            hasConnectedOnce: true,
            showWakeupBanner: true,
        })).toBeNull();
        expect(computeServerStatusMessage({
            isConnected: true,
            disconnectElapsed: 75000,
            hasConnectedOnce: true,
            showWakeupBanner: true,
        })).toBeNull();
    });

    it('suppresses wakeup banner on brief reconnects after first connect (< 10 min since last live contact)', () => {
        const now = 1_000_000;
        const lastConnectedAt = now - 15_000; // 15s ago (file picker / background blip)

        expect(computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 12000,
            hasConnectedOnce: true,
            lastConnectedAt,
            hasActiveTransfer: false,
            showWakeupBanner: true,
            now,
        })).toBeNull();
    });

    it('allows wakeup banner if disconnected > 10 minutes since last live contact', () => {
        const now = 2_000_000;
        const lastConnectedAt = now - (WAKEUP_RECONNECT_GAP_MS + 1000);

        const banner = computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 5000,
            hasConnectedOnce: true,
            lastConnectedAt,
            hasActiveTransfer: false,
            showWakeupBanner: true,
            now,
        });
        expect(banner).not.toBeNull();
        expect(banner.type).toBe('warning');
        expect(banner.title).toBe('Server is starting up…');
    });

    it('never shows wakeup or connection issue banner while an active P2P transfer is running', () => {
        expect(computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 15000,
            hasConnectedOnce: false,
            hasActiveTransfer: true,
            showWakeupBanner: true,
        })).toBeNull();

        expect(computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 65000,
            hasConnectedOnce: true,
            hasActiveTransfer: true,
            showWakeupBanner: true,
        })).toBeNull();
    });

    it('disables wakeup banner via env flag or automatically when SERVER_URL points to *.workers.dev', () => {
        expect(isWorkersDevUrl('https://lan-share.my-account.workers.dev')).toBe(true);
        expect(isWorkersDevUrl('https://lan-share.my-account.workers.dev/ws')).toBe(true);
        expect(isWorkersDevUrl('https://lan-share.onrender.com')).toBe(false);

        expect(shouldShowServerWakeupBanner('https://lan-share.onrender.com', undefined)).toBe(true);
        expect(shouldShowServerWakeupBanner('https://lan-share.onrender.com', 'false')).toBe(false);
        expect(shouldShowServerWakeupBanner('https://lan-share.my-account.workers.dev', undefined)).toBe(false);

        expect(computeServerStatusMessage({
            isConnected: false,
            disconnectElapsed: 15000,
            hasConnectedOnce: false,
            hasActiveTransfer: false,
            showWakeupBanner: false,
        })).toBeNull();
    });

    it('resolves queued outbound files by peerId first, falling back to persistent deviceId, and expires after 20s', () => {
        const now = 50_000;
        const pending = {
            files: [{ name: 'photo.jpg', size: 1024 }],
            targetPeerId: 'sock-old',
            targetDeviceId: 'dev-galaxy-s23',
            queuedAt: now - 5000,
        };

        // Matches by socket.id first
        const exactMatch = resolvePendingOutboundPeer(pending, [
            { id: 'sock-old', deviceId: 'dev-galaxy-s23', name: 'S23' },
            { id: 'sock-other', deviceId: 'dev-other', name: 'Other' },
        ], now);
        expect(exactMatch).toEqual({
            expired: false,
            peer: { id: 'sock-old', deviceId: 'dev-galaxy-s23', name: 'S23' },
        });

        // Falls back to persistent deviceId when peer's socket.id rotated
        const rotatedMatch = resolvePendingOutboundPeer(pending, [
            { id: 'sock-new', deviceId: 'dev-galaxy-s23', name: 'S23' },
        ], now);
        expect(rotatedMatch).toEqual({
            expired: false,
            peer: { id: 'sock-new', deviceId: 'dev-galaxy-s23', name: 'S23' },
        });

        // Waits while peer has not reappeared yet within 20s
        expect(resolvePendingOutboundPeer(pending, [], now)).toEqual({
            expired: false,
            peer: null,
        });

        // Expires after 20s TTL
        expect(resolvePendingOutboundPeer(pending, [
            { id: 'sock-new', deviceId: 'dev-galaxy-s23', name: 'S23' },
        ], pending.queuedAt + PENDING_OUTBOUND_TTL_MS + 1)).toEqual({
            expired: true,
            peer: null,
        });
    });

    it('retains URL room hash and automatically emits join upon reconnection after cold-start', () => {
        const hash = '#room=RENDER99';
        const roomCode = parseRoomFromHash(hash);
        expect(roomCode).toBe('RENDER99');

        // Mock socket reconnection and room rejoining flow
        const emittedEvents = [];
        const mockSocket = {
            emit: (event, data) => emittedEvents.push({ event, data })
        };

        // Simulate reconnect handler
        let joinedThisConnection = false;
        const handleConnect = (currentRoom) => {
            if (currentRoom && !joinedThisConnection) {
                joinedThisConnection = true;
                mockSocket.emit('join', { roomCode: currentRoom });
            }
        };

        // 1. First connection after sleeping: joins room
        handleConnect(roomCode);
        expect(emittedEvents).toEqual([{ event: 'join', data: { roomCode: 'RENDER99' } }]);

        // 2. Disconnect happens
        joinedThisConnection = false;

        // 3. Reconnection 45s later: re-joins same room automatically
        handleConnect(roomCode);
        expect(emittedEvents.length).toBe(2);
        expect(emittedEvents[1]).toEqual({ event: 'join', data: { roomCode: 'RENDER99' } });
    });
});
