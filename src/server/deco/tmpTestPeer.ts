// Test helper: an in-memory TMP peer for unit tests that need a Transport
// without SSH. The real-ssh2 tests use the fake Deco (deco/fake/).

import { PassThrough, Duplex } from "node:stream";
import { FrameReader, PT, encodeBiz, encodeTmpData, parseBiz, type BizPacket } from "./frame.ts";

export type PeerReply = (frame: Buffer) => void;
export type PeerHandler = (packet: BizPacket, reply: PeerReply) => void;

// A reply frame, as the router would send it.
export function replyFrame(p: {
  opcode: number;
  txid: number;
  body?: Buffer | string;
  ptype?: number;
  total?: number;
  offset?: number;
  err?: number;
}): Buffer {
  const body = Buffer.from(p.body ?? "");
  const packet = encodeBiz({
    opcode: p.opcode,
    ptype: p.ptype ?? PT.PULL_ACK,
    txid: p.txid,
    body,
    offset: p.offset,
  });
  packet.writeUInt32BE(p.total ?? body.length, 12);
  packet[5] = p.err ?? 0;
  return encodeTmpData(packet, 1);
}

export const emptyFrame = (): Buffer => encodeTmpData(Buffer.alloc(0), 1);

// Returns the client end (hand it to Transport.attach) and the peer end.
// ALLOC (opcode 1) is answered with a token unless `onPacket` is told to.
export function makePeer(onPacket: PeerHandler) {
  const toPeer = new PassThrough();
  const toClient = new PassThrough();
  const stream = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      toPeer.write(chunk);
      done();
    },
  });
  toClient.on("data", (chunk: Buffer) => stream.push(chunk));
  const reader = new FrameReader();
  const received: BizPacket[] = [];
  const reply: PeerReply = (frame) => void toClient.write(frame);
  toPeer.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      if (frame.kind !== "data") continue;
      const packet = parseBiz(frame.payload);
      received.push(packet);
      if (packet.opcode === 1) {
        reply(
          replyFrame({ opcode: 1, txid: packet.txid, body: "0123456789abcdef0123456789abcdef" }),
        );
      } else {
        onPacket(packet, reply);
      }
    }
  });
  return { stream, received, reply, raw: toClient };
}
