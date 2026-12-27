import 'reflect-metadata';
import {
  REQUIRES_CAPABILITY_METADATA_KEY,
  RequiresCapability,
} from '@/common/plans/requires-capability.decorator';

class GuardedController {
  @RequiresCapability('eventos.gestionar')
  create(): void {}
}

describe('@RequiresCapability', () => {
  it('guarda la capacidad en la metadata de la ruta', () => {
    expect(
      Reflect.getMetadata(
        REQUIRES_CAPABILITY_METADATA_KEY,
        GuardedController.prototype.create,
      ),
    ).toBe('eventos.gestionar');
  });

  it('rechaza una capacidad que no está en el catálogo', () => {
    expect(() => RequiresCapability('eventos.borrar' as never)).toThrow(
      /capacidad del catálogo/,
    );
  });

  it('rechaza una cadena vacía', () => {
    expect(() => RequiresCapability('' as never)).toThrow(
      /capacidad del catálogo/,
    );
  });
});
