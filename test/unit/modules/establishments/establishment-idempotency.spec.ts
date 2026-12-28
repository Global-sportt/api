import { type PrismaClient, UserStatus } from '@prisma/client';
import type {
  ParsedCreateEstablishment,
} from '@/modules/establishments/establishment-create.helpers';
import {
  executeEstablishmentCreation,
} from '@/modules/establishments/establishment-idempotency';
import type {
  CreatedEstablishment,
} from '@/modules/establishments/establishments.service';
import { IDEMPOTENCY_KEY, OTHER_TRANSFER_KEY } from './mocks/establishment-fixtures';
import {
  CREATED_VENUE,
  PARSED_CREATE_INPUT,
} from './mocks/establishment-service-fixtures';


const input: ParsedCreateEstablishment = PARSED_CREATE_INPUT;

const created: CreatedEstablishment = CREATED_VENUE;

function fixture() {
  const repository = {
    createMany: jest.fn().mockResolvedValue({ count: 1 }),
    findUnique: jest.fn(),
    update: jest.fn(),
  };
  const prisma = {
    $transaction: jest.fn((run: (tx: object) => unknown) =>
      run({ establishmentCreationRequest: repository }),
    ),
  } as unknown as Pick<PrismaClient, '$transaction'>;
  const write = jest.fn().mockResolvedValue(created);
  const onCreated = jest.fn();
  const options = {
    prisma,
    actorId: input.ownerUserId,
    idempotencyHeader: IDEMPOTENCY_KEY,
    input,
    write,
    onCreated,
  };
  return { options, repository };
}

describe('executeEstablishmentCreation', () => {
  it('guarda el alta una sola vez y recupera el recibo con los mismos datos normalizados', async () => {
    const { options, repository } = fixture();
    await expect(executeEstablishmentCreation(options)).resolves.toEqual(created);
    expect(repository.createMany).toHaveBeenCalledWith({
      data: {
        userId: input.ownerUserId,
        key: IDEMPOTENCY_KEY,
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      skipDuplicates: true,
    });
    const [{ data: { requestHash } }] = repository.createMany.mock.calls[0];
    const [{ data: { response }, where }] = repository.update.mock.calls[0];
    expect(response).not.toHaveProperty('transferKey');
    expect(response.createdAt).toBe(created.createdAt.toISOString());
    repository.createMany.mockResolvedValue({ count: 0 });
    repository.findUnique.mockResolvedValue({ requestHash, response });

    await expect(executeEstablishmentCreation({
      ...options,
      input: { ...input, timezone: created.timezone, currency: created.currency },
    })).resolves.toEqual(created);
    expect(repository.findUnique).toHaveBeenCalledWith({
      where: { ...where, user: { status: UserStatus.active } },
    });
    expect(options.write).toHaveBeenCalledTimes(1);
    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(options.onCreated).toHaveBeenCalledTimes(1);

    await expect(executeEstablishmentCreation({
      ...options,
      input: { ...input, transferKey: OTHER_TRANSFER_KEY },
    })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(options.write).toHaveBeenCalledTimes(1);
  });

  it('rechaza recuperar el recibo si la cuenta dejó de estar activa', async () => {
    const { options, repository } = fixture();
    repository.createMany.mockResolvedValue({ count: 0 });
    repository.findUnique.mockResolvedValue(null);

    await expect(executeEstablishmentCreation(options)).rejects.toMatchObject({
      status: 422,
      code: 'OWNER_NOT_FOUND',
    });
    expect(repository.findUnique).toHaveBeenCalledWith({
      where: {
        userId_key: { userId: options.actorId, key: options.idempotencyHeader },
        user: { status: UserStatus.active },
      },
    });
    expect(options.write).not.toHaveBeenCalled();
    expect(options.onCreated).not.toHaveBeenCalled();
  });

  it('mantiene el alta sin clave y no genera un recibo', async () => {
    const { options, repository } = fixture();
    await expect(executeEstablishmentCreation({ ...options, idempotencyHeader: undefined }))
      .resolves.toEqual(created);
    expect(repository.createMany).not.toHaveBeenCalled();
    expect(options.onCreated).toHaveBeenCalledWith(created);
  });
});
