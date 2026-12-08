import {
  extractOwnedObjectKey,
  isAccountDeletionObjectKey,
  isObjectKeyScopedToFormerUser,
  isPersonalObjectKey,
  objectKeyOwnerSegment,
  urlReferencesObjectKey,
} from './storage-key.util';

describe('storage-key.util', () => {
  it('acepta keys personales relativas', () => {
    expect(extractOwnedObjectKey('avatars/a.jpg')).toBe('avatars/a.jpg');
    expect(extractOwnedObjectKey('feed/b.png')).toBe('feed/b.png');
    expect(extractOwnedObjectKey('chat/c.webp')).toBe('chat/c.webp');
  });

  it('extrae key desde URL pública', () => {
    expect(
      extractOwnedObjectKey('https://cdn.example.com/drinkquest/avatars/uuid.jpg?x=1'),
    ).toBe('avatars/uuid.jpg');
  });

  it('rechaza scrape de promotions/drinks desde URL (solo personales por defecto)', () => {
    expect(extractOwnedObjectKey('promotions/x.jpg')).toBeNull();
    expect(extractOwnedObjectKey('drinks/y.png')).toBeNull();
    expect(isPersonalObjectKey('promotions/x.jpg')).toBe(false);
    expect(isAccountDeletionObjectKey('promotions/x.jpg')).toBe(true);
    expect(isAccountDeletionObjectKey('drinks/owner/uuid.png')).toBe(true);
    expect(isAccountDeletionObjectKey('https://evil.example/avatars/x.jpg')).toBe(false);
    expect(isAccountDeletionObjectKey('../etc/passwd')).toBe(false);
  });

  it('urlReferencesObjectKey detecta coincidencia por key o URL', () => {
    expect(urlReferencesObjectKey('drinks/u1/a.png', 'drinks/u1/a.png')).toBe(true);
    expect(
      urlReferencesObjectKey('https://cdn.example.com/bucket/drinks/u1/a.png', 'drinks/u1/a.png'),
    ).toBe(true);
    expect(urlReferencesObjectKey('promotions/other.png', 'drinks/u1/a.png')).toBe(false);
  });

  it('no inventa keys vacías', () => {
    expect(extractOwnedObjectKey(null)).toBeNull();
    expect(extractOwnedObjectKey('')).toBeNull();
  });

  it('C.4.1: scope de dueño en keys canónicas', () => {
    expect(objectKeyOwnerSegment('avatars/user-1/uuid.jpg')).toBe('user-1');
    expect(objectKeyOwnerSegment('avatars/legacy.jpg')).toBeNull();
    expect(isObjectKeyScopedToFormerUser('drinks/user-1/a.png', 'user-1')).toBe(true);
    expect(isObjectKeyScopedToFormerUser('drinks/other/a.png', 'user-1')).toBe(false);
    expect(isObjectKeyScopedToFormerUser('avatars/legacy.jpg', 'user-1')).toBe(true);
  });
});
