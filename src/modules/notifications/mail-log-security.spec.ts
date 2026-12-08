import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from './mail.service';

describe('MailService logs (SEC-7A-12)', () => {
  it('bootstrap no registra brevoKeyPrefix ni fragmentos de API key', () => {
    const loggerMessages: string[] = [];
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation((msg: unknown) => {
      loggerMessages.push(String(msg));
    });
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation((msg: unknown) => {
      loggerMessages.push(String(msg));
    });

    const config = {
      get: (key: string) => {
        if (key === 'smtp.enabled') return true;
        if (key === 'smtp.brevoApiKey') return 'xkeysib-TESTPREFIX1234567890abcdef';
        if (key === 'smtp.from') return 'noreply@drinkquest.app';
        return undefined;
      },
    } as unknown as ConfigService;

    const prev = process.env.MAIL_ENABLED;
    process.env.MAIL_ENABLED = 'true';
    try {
      new MailService(config);
      const joined = loggerMessages.join('\n');
      expect(joined).not.toContain('brevoKeyPrefix');
      expect(joined).not.toContain('xkeysib-TESTPREFIX');
      expect(joined).not.toContain('TESTPREFIX1234567890abcdef');
      expect(joined).toMatch(/hasBrevoKey=true/);
    } finally {
      if (prev === undefined) delete process.env.MAIL_ENABLED;
      else process.env.MAIL_ENABLED = prev;
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
