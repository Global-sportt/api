import { GeocodingStatus, type PrismaClient } from '@prisma/client';
import type {
  ParsedCreateEstablishment,
} from '@/modules/establishments/establishment-create.helpers';
import {
  executeEstablishmentCreation,
} from '@/modules/establishments/establishment-idempotency';
import type {
  CreatedEstablishment,
} from '@/modules/establishments/establishments.service';
import { ADDRESS, CITY, CONTACT_EMAIL, CURRENCY, MAIN_COURT_NAME, MAIN_SLUG, NORTH_SLUG, NORTH_VENUE_NAME, OTHER_TRANSFER_KEY, OWNER_SLUG, SHORT_CONTACT_PHONE, SOCCER_SLUG } from './mocks/establishment-fixtures';


const input: ParsedCreateEstablishment = {
  ownerUserId: 'user-1',
  name: NORTH_VENUE_NAME,
  slug: NORTH_SLUG,
  address: ADDRESS,
  city: CITY,
  contactEmail: CONTACT_EMAIL,
  contactPhone: SHORT_CONTACT_PHONE,
  sport: SOCCER_SLUG,
  presentationImageUrl: '/static/futbol.jpg',
  transferKey: 'referencia-original',
};

const created: CreatedEstablishment = {
  id: 'venue-1',
  name: input.name,
  slug: input.slug,
  address: input.address,
  city: input.city,
  description: null,
  logoUrl: null,
  primaryColor: null,
  secondaryColor: null,
  bannerUrl: null,
  latitude: null,
  longitude: null,
  geocodingStatus: GeocodingStatus.pending,
  contactEmail: input.contactEmail,
  contactPhone: input.contactPhone,
  timezone: 'America/Bogota',
  currency: CURRENCY,
  cancellationPolicy: null,
  usagePolicy: null,
  rules: null,
  imageUrl: null,
  transferKey: input.transferKey,
  paymentReminderMessageTemplate: null,
  status: 'active',
  notifyOwnerOnBooking: true,
  createdAt: new Date('2026-12-10T22:00:00.000Z'),
  defaultSpace: {
    id: 'space-1',
    name: MAIN_COURT_NAME,
    slug: MAIN_SLUG,
    sport: input.sport,
    presentationImageUrl: input.presentationImageUrl,
  },
  owner: {
    membershipId: 'membership-1',
    userId: input.ownerUserId,
    status: 'active',
    groups: [OWNER_SLUG],
  },
};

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
    idempotencyHeader: 'alta-norte',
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
        key: 'alta-norte',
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
      where: { ...where, user: { status: 'active' } },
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
        user: { status: 'active' },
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
