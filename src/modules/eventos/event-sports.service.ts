import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { SportDto } from './dto/sport.dto';

/**
 * Catálogo global de deportes. Lo siembra `prisma/seed.ts`; la sede no lo
 * administra, solo lo lee para configurar competencias.
 */
@Injectable()
export class EventSportsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<SportDto[]> {
    const sports = await this.prisma.sport.findMany({
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });

    return sports.map((sport) => ({
      id: sport.id,
      code: sport.code,
      name: sport.name,
    }));
  }
}
