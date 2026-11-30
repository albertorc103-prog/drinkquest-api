import { extractOwnedObjectKey, isPersonalObjectKey } from './storage-key.util';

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

  it('rechaza keys de otros usuarios/establecimientos', () => {
    expect(extractOwnedObjectKey('promotions/x.jpg')).toBeNull();
    expect(extractOwnedObjectKey('drinks/y.png')).toBeNull();
    expect(isPersonalObjectKey('promotions/x.jpg')).toBe(false);
  });

  it('no inventa keys vacías', () => {
    expect(extractOwnedObjectKey(null)).toBeNull();
    expect(extractOwnedObjectKey('')).toBeNull();
  });
});
