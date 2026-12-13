import { createHash } from 'node:crypto';
import { Prisma, UserStatus, type EstablishmentCreationRequest, type PrismaClient } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { normalizeIdempotencyKey } from '@/common/http/idempotency-key';
import {
  establishmentOwnerUnavailable,
  type ParsedCreateEstablishment,
} from './establishment-create.helpers';
import type { CreatedEstablishment } from './establishments.service';

type StoredCreation = Omit<CreatedEstablishment, 'createdAt' | 'transferKey'> & {
  createdAt: string;
};

type CreationOptions = {
  prisma: Pick<PrismaClient, '$transaction'>;
  actorId: string;
  idempotencyHeader?: string;
  input: ParsedCreateEstablishment;
  /**
   * Optional validation that must run inside the creation transaction, just
   * before the write and only on the fresh path. Checks that depend on stored
   * state (e.g. a slug already taken) belong here: running them before the
   * idempotency claim would answer 409 to a legitimate replay.
   */
  preflight?: (tx: Prisma.TransactionClient) => Promise<void>;
  write: (tx: Prisma.TransactionClient) => Promise<CreatedEstablishment>;
  onCreated: (result: CreatedEstablishment) => void;
};

export async function executeEstablishmentCreation({
  prisma,
  actorId,
  idempotencyHeader,
  input,
  preflight,
  write,
  onCreated,
}: CreationOptions): Promise<CreatedEstablishment> {
  const key = normalizeIdempotencyKey(idempotencyHeader);
  if (!key) {
    const result = await prisma.$transaction(async (tx) => {
      await preflight?.(tx);
      return write(tx);
    });
    onCreated(result);
    return result;
  }

  const requestHash = computeEstablishmentRequestHash(input);
  const operation = { userId: actorId, key };
  const where = { userId_key: operation };
  const outcome = await prisma.$transaction(async (tx) => {
    // A conflicting insert waits for the other transaction. This read then
    // sees the committed receipt under ReadCommitted isolation.
    const claim = await tx.establishmentCreationRequest.createMany({
      data: { ...operation, requestHash },
      skipDuplicates: true,
    });
    if (claim.count === 0) {
      const receipt = await tx.establishmentCreationRequest.findUnique({
        where: { ...where, user: { status: UserStatus.active } },
      });
      if (!receipt) throw establishmentOwnerUnavailable();
      return {
        result: readEstablishmentCreation(receipt, requestHash, input.transferKey),
        replay: true,
      };
    }

    await preflight?.(tx);
    const result = await write(tx);
    await tx.establishmentCreationRequest.update({
      where,
      data: { response: storeEstablishmentCreation(result) },
    });
    return { result, replay: false };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

  if (!outcome.replay) onCreated(outcome.result);
  return outcome.result;
}

function computeEstablishmentRequestHash(input: ParsedCreateEstablishment): string {
  const canonical = [
    1,
    input.ownerUserId,
    input.name,
    input.slug,
    input.address,
    input.city,
    input.contactEmail,
    input.contactPhone,
    input.sport,
    input.transferKey,
    input.timezone ?? 'America/Bogota',
    input.currency ?? 'COP',
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function storeEstablishmentCreation(result: CreatedEstablishment): Prisma.InputJsonObject {
  const { createdAt, transferKey: _transferKey, defaultSpace, ...fields } = result;
  return {
    ...fields,
    createdAt: createdAt.toISOString(),
    defaultSpace: { ...defaultSpace },
  };
}

function readEstablishmentCreation(
  receipt: Pick<EstablishmentCreationRequest, 'requestHash' | 'response'>,
  requestHash: string,
  transferKey: string,
): CreatedEstablishment {
  if (receipt.requestHash !== requestHash) {
    throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'La clave de idempotencia ya se usó con otros datos.');
  }
  if (!receipt.response) {
    throw new AppError(500, 'INTERNAL_ERROR', 'No pudimos recuperar el resultado del alta.');
  }
  // Restore the reference from the matching request so the receipt does
  // not store a second copy of the transfer key.
  const stored = receipt.response as unknown as StoredCreation;
  return { ...stored, createdAt: new Date(stored.createdAt), transferKey };
}
