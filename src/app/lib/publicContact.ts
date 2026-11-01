export interface PublicContactLinks {
  phoneHref?: string;
  emailHref?: string;
}

export function getPublicContactLinks(phone: string, email: string): PublicContactLinks {
  const trimmedPhone = phone.trim();
  const normalizedPhone = trimmedPhone.replace(/[^\d+]/g, "");
  const trimmedEmail = email.trim();

  return {
    ...(normalizedPhone && /\d/.test(normalizedPhone)
      ? { phoneHref: `tel:${normalizedPhone}` }
      : {}),
    ...( /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)
      ? { emailHref: `mailto:${trimmedEmail}` }
      : {}),
  };
}
