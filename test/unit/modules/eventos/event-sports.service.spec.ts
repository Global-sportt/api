import type { PrismaService } from '@/prisma/prisma.service';
import { EventSportsService } from '@/modules/eventos/event-sports.service';

const NOW = new Date('2026-12-02T12:00:00.000Z');

describe('EventSportsService', () => {
  it('lista el catálogo ordenado por nombre', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { id: '1', code: 'futbol', name: 'Fútbol', createdAt: NOW, updatedAt: NOW },
      { id: '2', code: 'padel', name: 'Pádel', createdAt: NOW, updatedAt: NOW },
    ]);
    const service = new EventSportsService({
      sport: { findMany },
    } as unknown as PrismaService);

    const result = await service.list();

    expect(findMany).toHaveBeenCalledWith({
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
    expect(result).toEqual([
      { id: '1', code: 'futbol', name: 'Fútbol' },
      { id: '2', code: 'padel', name: 'Pádel' },
    ]);
  });
});
