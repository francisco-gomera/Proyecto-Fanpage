type DateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

const localDateTimePattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

function parseLocalDateTime(value: string): DateTimeParts {
  const match = localDateTimePattern.exec(value);
  if (!match) throw new Error('Fecha y hora local inválidas');
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
  };
}

function partsInTimeZone(timestamp: number, timeZone: string): DateTimeParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const formattedParts = formatter.formatToParts(new Date(timestamp));
  const partValue = (type: Intl.DateTimeFormatPartTypes) => {
    const value = formattedParts.find((part) => part.type === type)?.value;
    if (value === undefined) throw new Error(`No se pudo calcular ${type} para ${timeZone}`);
    return Number(value);
  };
  return {
    year: partValue('year'),
    month: partValue('month'),
    day: partValue('day'),
    hour: partValue('hour'),
    minute: partValue('minute'),
  };
}

function asUtc(parts: DateTimeParts) {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

export function zonedDateTimeToUtc(value: string, timeZone: string) {
  const requested = parseLocalDateTime(value);
  const requestedAsUtc = asUtc(requested);
  let candidate = requestedAsUtc;

  for (let iteration = 0; iteration < 4; iteration += 1) {
    const represented = asUtc(partsInTimeZone(candidate, timeZone));
    const adjustment = requestedAsUtc - represented;
    candidate += adjustment;
    if (adjustment === 0) break;
  }

  if (asUtc(partsInTimeZone(candidate, timeZone)) !== requestedAsUtc) {
    throw new Error('Esa hora local no existe en la región seleccionada por un cambio de horario');
  }
  return new Date(candidate).toISOString();
}

export function supportedTimeZones() {
  const intl = Intl as typeof Intl & {
    supportedValuesOf?: (key: 'timeZone') => string[];
  };
  return (
    intl.supportedValuesOf?.('timeZone') ?? [
      'America/La_Paz',
      'America/Lima',
      'America/Santiago',
      'America/Bogota',
      'America/Mexico_City',
      'America/New_York',
      'Europe/Madrid',
      'UTC',
    ]
  );
}

export function timeZoneOffset(timeZone: string, date = new Date()) {
  const value = new Intl.DateTimeFormat('es', {
    timeZone,
    timeZoneName: 'shortOffset',
  })
    .formatToParts(date)
    .find((part) => part.type === 'timeZoneName')?.value;
  return (value ?? 'GMT').replace('GMT', 'UTC');
}

export function timeZoneLabel(timeZone: string) {
  const location = timeZone.split('/').slice(1).join(' / ').replaceAll('_', ' ');
  return `${location || timeZone} · ${timeZoneOffset(timeZone)}`;
}
