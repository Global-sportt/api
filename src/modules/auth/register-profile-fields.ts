import type { ProfileSex } from '@prisma/client';
import { buildDisplayName, PROFILE_FIELD_LIMITS } from '@/modules/users/profile.constants';
import {
  normalizeNationalId,
  parseBirthDate,
  requireTrimmedText,
} from '@/modules/users/profile-validation';
import type { RegisterDto } from './dto/register.dto';

export interface RegisterProfileFields {
  firstName: string;
  lastName: string;
  displayName: string;
  nationalId: string;
  residenceAddress: string;
  residenceCity: string;
  residenceCountry: string;
  residenceCityCode: string;
  birthDate: Date;
  sex: ProfileSex;
}

export function buildRegisterProfileFields(dto: RegisterDto): RegisterProfileFields {
  const firstName = requireTrimmedText(
    dto.firstName,
    'firstName',
    PROFILE_FIELD_LIMITS.firstName,
  );
  const lastName = requireTrimmedText(
    dto.lastName,
    'lastName',
    PROFILE_FIELD_LIMITS.lastName,
  );

  return {
    firstName,
    lastName,
    displayName: buildDisplayName(firstName, lastName),
    nationalId: normalizeNationalId(dto.nationalId),
    residenceAddress: requireTrimmedText(
      dto.residenceAddress,
      'residenceAddress',
      PROFILE_FIELD_LIMITS.residenceAddress,
    ),
    residenceCity: requireTrimmedText(
      dto.residenceCity,
      'residenceCity',
      PROFILE_FIELD_LIMITS.residenceCity,
    ),
    residenceCountry: dto.residenceCountry,
    residenceCityCode: dto.residenceCityCode,
    birthDate: parseBirthDate(dto.birthDate),
    sex: dto.sex,
  };
}