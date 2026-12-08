import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../../common/errors/app-exception';

export class AuthEmailNotVerifiedException extends AppException {
  constructor(
    message = 'Debes verificar tu correo antes de realizar esta acción',
  ) {
    super('AUTH_EMAIL_NOT_VERIFIED', message, HttpStatus.FORBIDDEN);
  }
}