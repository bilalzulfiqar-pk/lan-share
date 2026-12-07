# Transfer Engine Performance & Architecture Notes

This document explains how LAN Share's WebRTC transfer pipeline is engineered, what each layer can sustain in isolation, and where browser transport limits apply on real-world Wi-Fi networks.

---

## 1. End-to-End Transfer Pipeline

Data flow in [transferEngine.js](../client/src/lib/transferEngine.js) and [protocol.js](../client/src/lib/protocol.js) is decoupled across four stages:

| Stage | Configuration | Purpose |
| :--- | :--- | :--- |
| **Sender Disk Read** | `DISK_READ_BLOCK_BYTES = 1 MiB` (`1,048,576` B) with double-buffered prefetch | Reads the next `1 MiB` block asynchronously while the current block transmits, reducing Android Storage Access Framework (SAF) Binder IPC overhead. |
| **Wire Chunking** | `MAX_CHUNK_SIZE_BYTES = 64 KiB` (`65,536` B) via zero-copy `Uint8Array` views | Slices `1 MiB` blocks into `new Uint8Array(blockBuffer, subOffset, len)` views for `RTCDataChannel.send()`, avoiding `16` `ArrayBuffer` allocations/copies per MiB and staying within universal cross-browser SCTP limits. |
| **Backpressure Control** | `SEND_HIGH_WATER_BYTES = 2 MiB`, `SEND_LOW_WATER_BYTES = 1 MiB`, `25 ms` fallback poll | Aligned with Chromium `dcSCTP`'s `~2,000,000`-byte `max_send_buffer_size` (`DcSctpOptions`), keeping `>= 1 MiB` queued in-flight (`> 2.5x–20x` LAN BDP) without piling multi-megabyte bursts in Blink's user-space queue. |
| **Receiver Storage Sink** | `DISK_WRITE_BATCH_BYTES = 1 MiB` (`OPFS` / `File System Access`), RAM `<= 512 MiB` on desktop | Desktop Chrome transfers `<= 512 MiB` stay in RAM until completion (`new Blob`); larger desktop transfers and mobile (`OPFS`) batch incoming chunks into `1 MiB` `FileSystemWritableFileStream.write()` calls, flushing at `1 MiB` boundaries, `FILE_END`, and `channel.onclose`. |
| **Integrity Hashing** | `hash-wasm` incremental SHA-256 | Computes SHA-256 on both peers without copying chunks, including `1 MiB` prefix hashing (`0..fromOffset`) on mid-transfer resumption. |
| **UI Telemetry** | `PROGRESS_EMIT_INTERVAL_MS = 300 ms`, EMA (`alpha = 0.3`), zero per-chunk ACKs | Progress and speed updates are throttled to `~3.3 Hz` in `createProgressTracker()` so React rendering does not contend with the data loop. |

---

## 2. Isolated Pipeline Measurements

- **WebAssembly SHA-256 (`hash-wasm`):** Benchmarked locally in Node/V8 at **`296.0 MB/s`** (`337.8 ms` per `100 MiB` via `64 KiB` updates) and **`303.2 MB/s`** (`329.8 ms` per `100 MiB` via `1 MiB` updates).
- **Direct Local Routing:** Live WebRTC `getStats()` candidate-pair telemetry confirms direct local peer-to-peer UDP routing (`~1–8 ms` RTT on local Wi-Fi, bypassing cloud TURN relays).

Because hashing (`~300 MB/s`), zero-copy chunking, `1 MiB` batched disk I/O, and throttled UI updates run well above network wire rates, client CPU and storage I/O are not the bottleneck on local Wi-Fi.

---

## 3. Browser Transport Ceilings & Wi-Fi Physics

Real-world throughput over local Wi-Fi in a browser tab is governed by external transport constraints rather than application JavaScript:

1. **Chromium Single-Tab `RTCDataChannel` LAN Cap (`~5 MB/s` / `~40 Mbps`):**
   In Chromium-based browsers, a single renderer tab's WebRTC/SCTP pipeline (`dcSCTP` over DTLS/UDP) hits a documented `~5 MB/s` throughput ceiling over real non-loopback LAN RTTs even when CPU and network interfaces have ample headroom ([Chromium Issue #588541104](https://issues.chromium.org/issues/588541104)).
2. **Infrastructure Wi-Fi 2-Hop Airtime & Ordered SCTP Recovery:**
   On standard router/AP Wi-Fi, every packet crosses the wireless medium twice (`Sender -> AP -> Receiver`) over shared half-duplex airtime. Reliable, ordered `RTCDataChannel` delivery (`ordered: true`) pauses downstream delivery and triggers congestion-window (`cwnd`) backoff whenever Wi-Fi frames drop or retransmit. Public/campus APs may also enforce per-client rate limits regardless of 2.4 GHz or 5 GHz association.
3. **Asymmetric Mobile Sender Overhead:**
   When a smartphone acts as sender, Android SAF `File.slice().arrayBuffer()` Binder IPC, mobile WASM/DTLS crypto without ARMv8 WASM SHA extensions, and lower-power mobile Wi-Fi TX radios / power-saving states can make mobile-to-laptop slightly slower than laptop-to-mobile.

---

## 4. Intentional Engineering Tradeoffs

- **No Multi-Channel Striping:** Opening multiple `RTCDataChannel`s or `RTCPeerConnection`s inside the same browser tab shares Chromium's single-renderer transport pool while adding chunk-reordering complexity.
- **64 KiB Wire Chunk Cap:** Keeping `MAX_CHUNK_SIZE_BYTES = 65536` (`64 KiB`) avoids SCTP EOR/buffer incompatibilities across Chrome, Edge, Safari, and Firefox; SCTP fragments messages to `~1,200`-byte MTU packets over UDP regardless of larger application message sizes.
- **Safety Guarantees Preserved:** All optimizations preserve `100%` backward compatibility on the wire, exact `state.received` byte-offset resumption across disconnects, clean cancellation/OPFS cleanup, and bit-for-bit SHA-256 verification.
