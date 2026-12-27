import { validateFieldAssessments } from "./scripts/field-assessments";
import { createInterface } from "readline";
import { appendFileSync, readFileSync, writeFileSync } from "fs";
import AdmZip from "adm-zip";
import REGIONS from "./data/country/regions.json";
import IMPACTS from "./data/energy/energy-impacts.json";
import { PassThrough } from "stream";
import ReadableStream = NodeJS.ReadableStream;
import { Readable } from "node:stream";
import { restoreLegacyElectricity, LegacyElectricitySnapshot } from "./scripts/electricity-history";

const MIN_YEAR = 2019;
const CURRENT_MONTH = new Date().getUTCMonth();
const CURRENT_YEAR = new Date().getUTCFullYear();
const ENERGIES = [
  "Bioenergy",
  "Coal",
  "Gas",
  "Hydro",
  "Nuclear",
  "Other Fossil",
  "Other Renewables",
  "Solar",
  "Wind",
] as const;
const GREEN_ENERGIES = ["Bioenergy", "Hydro", "Solar", "Wind"] as const;
type Energy = (typeof ENERGIES)[number];
type GreenEnergy = (typeof GREEN_ENERGIES)[number];
const FOSSIL_FUELS: Energy[] = ["Bioenergy", "Coal", "Gas", "Other Fossil", "Other Renewables"];

const EMBER_MONTHLY_DATA = `https://files.ember-energy.org/public-downloads/generation/outputs/release_generation_monthly_global.csv`;
const EMBER_YEARLY_DATA = `https://files.ember-energy.org/public-downloads/generation/outputs/release_generation_yearly_global.csv`;
const EMBER_WORLD = "World";
const EMBER_REGIONS = [
  "Africa",
  "Asia",
  "Europe",
  "Latin America and Caribbean",
  "Middle East",
  "North America",
  "Oceania",
];
const COUNTRY_EMBER_REGIONS: Record<string, (typeof EMBER_REGIONS)[number]> = {};
const CLOUDS = ["aws", "azure", "gcp", "oracle", "ovhcloud", "scaleway"];

const isWorld = (region: string) => region === EMBER_WORLD;
const isContinent = (region: string) => EMBER_REGIONS.indexOf(region) >= 0;
const isCountry = (region: string) => !isWorld(region) && !isContinent(region) && !isSubdivision(region);
const isSubdivision = (region: string) => /^[a-z]{2}-[a-z]{2}$/i.test(region);
const isRegion = (region: string) => isCountry(region) || isSubdivision(region);

const REGION_FILTERS = {
  world: isWorld,
  continent: isContinent,
  country: isCountry,
  subdivision: isSubdivision,
};

const fetchToBuffer = async (url: string): Promise<Buffer> => {
  const response = await fetch(url, {
    agent: new (require("https").Agent)({ rejectUnauthorized: false }),
  } as any);

  if (!response.ok) {
    throw new Error(`Request failed with status code ${response.status}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
};

const processData = (
  input: ReadableStream,
  process: (values: Record<string, string | number | Date>) => void,
  requiredHeaders: string[] = []
): Promise<void> => new Promise((resolve, reject) => {
  const headers: string[] = [];
  const rl = createInterface({ input, crlfDelay: Infinity });
  let failed = false;
  const fail = (error: unknown) => {
    if (failed) return;
    failed = true;
    reject(error);
    rl.close();
  };
  input.once("error", fail);
  rl.once("error", fail);
  // Consume lines synchronously: a buffered ZIP entry can close readline before
  // Node 24's async iterator drains its queue and tries to resume the closed interface.
  rl.on("line", (line) => {
    if (failed || !line.trim()) return;
    try {
      const values = line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
      if (headers.length === 0) {
        headers.push(
          ...values.map((header) => header.trim().toLowerCase().replace(/^"|"$/g, "").trim().replace(/\s+/g, "_"))
        );
        const missing = requiredHeaders.filter((header) => !headers.includes(header));
        if (missing.length) throw new Error(`Unexpected CSV schema: missing columns ${missing.join(", ")}`);
      } else {
        process(
          headers.reduce<Record<string, string | number | Date>>((acc, header, index) => {
            const value = values[index]?.trim().replace(/^"|"$/g, "").trim();
            if (value === "") acc[header] = null;
            else if (/^\d{4}-\d{2}-\d{2}$/i.test(value)) acc[header] = new Date(value);
            else if (/^-?\d+(?:\.\d+)?$/i.test(value)) acc[header] = parseFloat(value);
            else acc[header] = value;
            return acc;
          }, {})
        );
      }
    } catch (error) {
      fail(error);
    }
  });
  rl.once("close", () => {
    input.removeListener("error", fail);
    rl.removeListener("error", fail);
    if (failed) return;
    if (!headers.length && requiredHeaders.length) reject(new Error("Unexpected CSV schema: empty response"));
    else resolve();
  });
});

const fetchAndProcess = async (
  url: string,
  onProcess: (values: Record<string, string | number | Date>) => void,
  requiredHeaders: string[]
): Promise<boolean> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Request failed with status code ${response.status}: ${url}`);
  if (!response.body) throw new Error(`Empty response body: ${url}`);
  const nodeStream = Readable.fromWeb(response.body as any);
  try {
    await processData(nodeStream, onProcess, requiredHeaders);
  } finally {
    nodeStream.destroy();
  }
  return true;
};

type Mix<T extends string> = { [energy in T]: number };

type Impacts = {
  adpe: number; // Abiotic Depletion Potential (Resource use, minerals and metals)
  ap: number; // Acidification Power
  ctue: number; // Comparative Toxic Unit (Ecotoxicity, freshwater)
  "ctuh-c": number; // Comparative Toxic Unit (Human, cancer)
  gwp: number; // Global Warming Potential (Climate change)
  ir: number; // Ionising radiation (human health)
  "ctuh-nc": number; // Comparative Toxic Unit (Human, non-cancer)
  pm: number; // Particulate matter emission
  wu: number; // Water use
};

const EMPTY_IMPACTS: Impacts = { adpe: 0, ap: 0, ctue: 0, "ctuh-c": 0, "ctuh-nc": 0, gwp: 0, ir: 0, pm: 0, wu: 0 };
const EMPTY_MIX: Mix<Energy> = {
  Bioenergy: 0,
  Coal: 0,
  Gas: 0,
  Hydro: 0,
  Nuclear: 0,
  "Other Fossil": 0,
  "Other Renewables": 0,
  Solar: 0,
  Wind: 0,
};
const EMPTY_GREEN_MIX: Mix<GreenEnergy> = {
  Bioenergy: 0,
  Hydro: 0,
  Solar: 0,
  Wind: 0,
};

const combine = <T extends { [k: string]: number }>({
  source,
  sourceCoeff,
  target,
  targetCoeff = 1,
}: {
  source?: T;
  target?: T;
  sourceCoeff?: number;
  targetCoeff?: number;
}): T =>
  Object.keys(source).reduce(
    (target: any, k) => {
      target[k] = target[k] * targetCoeff + source[k] * sourceCoeff;
      return target;
    },
    { ...target }
  );

type Aggregate = {
  mix: Mix<Energy>;
  importedTWh: number;
  generatedTWh: number;
  accuracy?: "world" | "continent" | "country" | "subdivision";
  freshness?: number;
  source?: "eia" | "ember" | "statcan";
};

type Aggregates = {
  [region: string]: {
    [period: string]: Aggregate;
  };
};

const cloneAggregate = (aggregate: Aggregate): Aggregate => ({
  ...aggregate,
});

const groupBy = (values: any[], fields: string[]) => {
  fields = [...fields];
  const field = fields.shift();
  if (!field) return values;
  const result: any[] = values.reduce((obj, value) => {
    const current = { ...value };
    if (fields.length) {
      if (!obj[current[field]]) obj[current[field]] = [];
      obj[current[field]].push(current);
    } else {
      obj[current[field]] = current;
    }
    delete current[field];
    return obj;
  }, {});
  if (fields.length) {
    for (const key in result) {
      result[key] = groupBy(result[key], fields.slice());
    }
  }
  return result;
};

type CsvValue = string | number | boolean | null | undefined;

const escapeCsvValue = (value: CsvValue): string => {
  if (value == null) return "";
  const stringValue = String(value);
  return /[",\r\n]/.test(stringValue) ? `"${stringValue.replace(/"/g, '""')}"` : stringValue;
};

const exportToCsv = (file: string, values: Record<string, CsvValue>[], headers?: string[]) => {
  headers = headers ?? Object.keys(values[0]);
  for (const [index, line] of values.entries()) {
    for (const header of headers) {
      const value = line[header];
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error(`${file}: non-finite ${header} at row ${index + 2}: ${value}`);
      }
    }
  }
  writeFileSync(file, headers.join(",") + "\r\n");
  for (const line of values)
    appendFileSync(file, headers.map((header) => escapeCsvValue(line[header])).join(",") + "\r\n");
};

const REFERENCE_FACTOR_HEADERS = [
  "id",
  "location",
  "period",
  "unit",
  "adpe",
  "ap",
  "ctue",
  "ctuh-c",
  "ctuh-nc",
  "gwp",
  "ir",
  "pm",
  "wu",
  "source",
  "sourceUrl",
] as const;
const REFERENCE_FACTOR_IMPACTS = ["adpe", "ap", "ctue", "ctuh-c", "ctuh-nc", "gwp", "ir", "pm", "wu"] as const;
const REFERENCE_FACTOR_UNITS = ["pkm", "vkm", "kWh"] as const;
const REFERENCE_FACTOR_DIRECTORIES = ["transport", "facility"] as const;

type ReferenceFactorImpact = (typeof REFERENCE_FACTOR_IMPACTS)[number];
type ReferenceFactor = {
  id: string;
  location: string;
  period: string;
  unit: (typeof REFERENCE_FACTOR_UNITS)[number];
  source: string;
  sourceUrl: string;
} & Partial<Record<ReferenceFactorImpact, number>>;

const validateReferenceFactors = (directory: string, input: unknown): ReferenceFactor[] => {
  if (!Array.isArray(input) || input.length === 0) throw new Error(`${directory} factors must be a non-empty array`);

  const keys = new Set<string>();
  const allowedFields = new Set<string>(REFERENCE_FACTOR_HEADERS);

  return input.map((value, index) => {
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${directory} factor #${index + 1} must be an object`);
    }

    const factor = value as ReferenceFactor;
    const prefix = `${directory} factor #${index + 1}`;
    const unknownFields = Object.keys(factor).filter((field) => !allowedFields.has(field));
    if (unknownFields.length) throw new Error(`${prefix} has unknown fields: ${unknownFields.join(", ")}`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(factor.id)) throw new Error(`${prefix} has an invalid id`);
    if (!/^[A-Z]{2}$/.test(factor.location)) throw new Error(`${prefix} has an invalid location`);
    if (!/^\d{4}$/.test(factor.period)) throw new Error(`${prefix} has an invalid annual period`);
    if (!REFERENCE_FACTOR_UNITS.includes(factor.unit)) throw new Error(`${prefix} has an invalid unit`);
    if (typeof factor.source !== "string" || factor.source.trim() === "") throw new Error(`${prefix} has no source`);
    if (typeof factor.sourceUrl !== "string") throw new Error(`${prefix} has no sourceUrl`);

    let sourceUrl: URL;
    try {
      sourceUrl = new URL(factor.sourceUrl);
    } catch {
      throw new Error(`${prefix} has an invalid sourceUrl`);
    }
    if (sourceUrl.protocol !== "https:") throw new Error(`${prefix} sourceUrl must use HTTPS`);

    for (const impact of REFERENCE_FACTOR_IMPACTS) {
      const impactValue = factor[impact];
      if (impact === "gwp" && impactValue == null) throw new Error(`${prefix} has no gwp`);
      if (impactValue != null && (!Number.isFinite(impactValue) || impactValue < 0)) {
        throw new Error(`${prefix} has an invalid ${impact}`);
      }
    }

    const key = `${factor.id}:${factor.location}:${factor.period}`;
    if (keys.has(key)) throw new Error(`${directory} factors contain duplicate key ${key}`);
    keys.add(key);
    return factor;
  });
};

const synchronizeElectricityFactors = (factors: ReferenceFactor[]): ReferenceFactor[] => {
  const sources = {
    FR: JSON.parse(readFileSync("./data/factor/country-yearly.json", "utf-8")).FR,
    EU: JSON.parse(readFileSync("./data/factor/continent-yearly.json", "utf-8")).Europe,
  } as Record<string, Record<string, Partial<Record<ReferenceFactorImpact, number>>>>;
  const synchronized: ReferenceFactor[] = [];

  for (const [location, periods] of Object.entries(sources)) {
    const template = factors.find(
      ({ id, location: factorLocation }) => id === "electricity-grid" && factorLocation === location
    );
    if (!template) throw new Error(`facility electricity metadata for ${location} is missing`);
    if (!periods || Object.keys(periods).length === 0) {
      throw new Error(`facility electricity source for ${location} is empty`);
    }

    for (const [period, impacts] of Object.entries(periods)) {
      const factor = { ...template, period };
      for (const impact of REFERENCE_FACTOR_IMPACTS) {
        const value = impacts?.[impact];
        if (!Number.isFinite(value) || value < 0) {
          throw new Error(`facility electricity source has an invalid ${impact} for ${location}:${period}`);
        }
        factor[impact] = value;
      }
      synchronized.push(factor);
    }
  }

  return [
    ...synchronized,
    ...factors.filter(({ id, location }) => id !== "electricity-grid" || !Object.keys(sources).includes(location)),
  ];
};

const generateReferenceFactors = async () => {
  process.stdout.write(`Exporting reference factors...\n`);
  for (const directory of REFERENCE_FACTOR_DIRECTORIES) {
    let factors = validateReferenceFactors(
      directory,
      JSON.parse(readFileSync(`./data/${directory}/factors.json`, "utf-8"))
    );
    if (directory === "facility") {
      factors = validateReferenceFactors(directory, synchronizeElectricityFactors(factors));
      writeFileSync(`./data/${directory}/factors.json`, JSON.stringify(factors, null, 2) + "\n");
    }
    exportToCsv(`./data/${directory}/factors.csv`, factors, [...REFERENCE_FACTOR_HEADERS]);
  }
};

const degToRad = (deg: number) => deg * (Math.PI / 180.0);
const computeDistance = (
  origin: { lat: number; lon: number },
  destination: { lat: number; lon: number },
  precision = 3
) => {
  const cosine =
    Math.cos(degToRad(90 - origin.lat)) * Math.cos(degToRad(90 - destination.lat)) +
    Math.sin(degToRad(90 - origin.lat)) *
      Math.sin(degToRad(90 - destination.lat)) *
      Math.cos(degToRad(origin.lon - destination.lon));
  // Floating-point rounding can put identical or antipodal points outside acos's domain.
  return (
    Math.round(Math.acos(Math.max(-1, Math.min(1, cosine))) * 6371 * Math.pow(10, precision)) /
    Math.pow(10, precision)
  );
};

const roundNumber = (value: number, significationDigits = 6): number => {
  if (value === 0) return 0;
  const exp = Math.floor(Math.log10(Math.abs(value)));
  const coeff = value / Math.pow(10, exp);
  return parseFloat(coeff.toFixed(significationDigits - 1) + "e" + exp);
};
const roundRatio = (value: number, maxDigits = 4): number => {
  return parseFloat(value.toFixed(maxDigits));
};

const sanitizeData = async (aggregates: Aggregates) => {
  process.stdout.write(`Removing empty data...`);
  let deletions = 0;
  for (const region of Object.keys(aggregates)) {
    for (const period of Object.keys(aggregates[region])) {
      const { generatedTWh, importedTWh } = aggregates[region][period];
      if (generatedTWh + importedTWh === 0) {
        deletions++;
        delete aggregates[region][period];
      }
    }
  }
  process.stdout.write(`${deletions} deletions\n`);
  process.stdout.write(`Filling missing data\n`);
  const passes: { yearly: boolean; scope: keyof typeof REGION_FILTERS }[] = [
    { yearly: true, scope: "world" },
    { yearly: true, scope: "continent" },
    { yearly: true, scope: "country" },
    { yearly: true, scope: "subdivision" },
    { yearly: false, scope: "world" },
    { yearly: false, scope: "continent" },
    { yearly: false, scope: "country" },
    { yearly: false, scope: "subdivision" },
  ];
  for (const { yearly, scope } of passes) {
    let additions = 0;
    process.stdout.write(`- ${yearly ? "yearly" : "monthly"} ${scope} data... `);
    for (const region of Object.keys(aggregates).filter((region) => REGION_FILTERS[scope](region))) {
      let last: Aggregate;
      const fill = (period: string, year: string): Aggregate => {
        if (!aggregates[region][period]) {
          if (last) aggregates[region][period] = cloneAggregate(last);
          else if (!yearly) {
            aggregates[region][period] = cloneAggregate(aggregates[region][year]);
          } else if (scope === "continent") {
            aggregates[region][period] = cloneAggregate(aggregates[EMBER_WORLD][period]);
            aggregates[region][period].generatedTWh = 1e-12; // 1Wh
            aggregates[region][period].importedTWh = 0;
          } else if (scope === "country") {
            aggregates[region][period] = cloneAggregate(aggregates[COUNTRY_EMBER_REGIONS[region]][period]);
            aggregates[region][period].generatedTWh = 1e-12; // 1Wh
            aggregates[region][period].importedTWh = 0;
          } else if (scope === "subdivision") {
            aggregates[region][period] = cloneAggregate(aggregates[region.slice(0, 2)][period]);
            aggregates[region][period].generatedTWh = 1e-12; // 1Wh
            aggregates[region][period].importedTWh = 0;
          } else throw new Error(`Cannot fill missing ${scope} data for region ${region} and period ${period}`);
          additions++;
        }
        return aggregates[region][period];
      };
      for (let year = MIN_YEAR; year <= CURRENT_YEAR; year++) {
        if (yearly) {
          last = fill(`${year}`, `${year}`);
        } else {
          for (let month = 0; month <= 11; month++) {
            last = fill(new Date(Date.UTC(year, month, 1)).toISOString().substring(0, 7), `${year}`);
          }
        }
      }
    }
    process.stdout.write(`${additions} additions\n`);
  }
};

const fetchWorldMix = async (aggregates: Aggregates) => {
  process.stdout.write(`Fetching energy data\n`);
  for (const [url, yearly] of [[EMBER_YEARLY_DATA, true], [EMBER_MONTHLY_DATA, false]] as const) {
    let lines = 0;
    process.stdout.write(`- reading from ${url}... `);
    // Ember's July 2026 export has one row per area/period/source, with metrics in columns.
    await fetchAndProcess(url, (data) => {
      const source = data.electricity_source;
      if (typeof source !== "string") throw new Error(`Invalid Ember electricity source for ${data.area}`);
      const sourceName = source.toLowerCase();
      const energy = ENERGIES.find((energy) => energy.toLowerCase() === sourceName);
      if (!energy && sourceName !== "total generation" && sourceName !== "net imports") {
        if (String(data.is_aggregated_source).toLowerCase() === "false") {
          throw new Error(`Unsupported Ember electricity source: ${source}`);
        }
        return;
      }
      const value = energy ? data["share_of_generation_(%)"] : data["generation_(twh)"];
      // Undefined shares (for example when total generation is zero) are not numeric zero.
      if (value == null) return;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Invalid Ember value for ${data.area} / ${source}: ${value}`);
      }
      const date = data.date;
      const year = data.year;
      if (yearly ? typeof year !== "number" || !Number.isInteger(year)
        : !(date instanceof Date) || !Number.isFinite(date.getTime())) {
        throw new Error(`Invalid Ember ${yearly ? "year" : "date"} for ${data.area}`);
      }
      const period = yearly ? `${year}` : (date as Date).toISOString().substring(0, 7);
      if (Number(period.substring(0, 4)) < MIN_YEAR) return;
      const country = String(data.area_type).startsWith("Country");
      const region = country
        ? REGIONS.find(({ "alpha-3": alpha3 }) => alpha3 === data.iso_3_code)?.["alpha-2"]
        : data.area as string;
      if (!region) throw new Error(`Unknown Ember area: ${data.iso_3_code ?? data.area}`);
      // Ignore regional groupings outside the existing world/continent referential.
      if (!country && isCountry(region)) return;
      if (country) {
        const emberRegion = data.ember_region as string;
        if (!EMBER_REGIONS.includes(emberRegion)) throw new Error(`Unknown Ember region for ${region}: ${emberRegion}`);
        COUNTRY_EMBER_REGIONS[region] = emberRegion;
      }
      if (!aggregates[region]) aggregates[region] = {};
      if (!aggregates[region][period])
        aggregates[region][period] = {
          mix: { ...EMPTY_MIX },
          importedTWh: 0,
          generatedTWh: 0,
        };
      if (energy) aggregates[region][period].mix[energy] = value / 100;
      else if (sourceName === "total generation") aggregates[region][period].generatedTWh = value;
      else aggregates[region][period].importedTWh = value; // Signed net imports; downstream handling is unchanged.
      lines++;
    }, ["area", "iso_3_code", "area_type", yearly ? "year" : "date", "ember_region",
      "electricity_source", "is_aggregated_source", "generation_(twh)", "share_of_generation_(%)"]);
    if (!lines) throw new Error(`No usable Ember data: ${url}`);
    process.stdout.write(`${lines} lines processed\n`);
  }
};

const finalizeSubdivisionMix = (aggregates: Aggregates, country: string) => {
  for (const [region, periods] of Object.entries(aggregates).filter(([region]) => region.startsWith(`${country}-`))) {
    for (const [period] of Object.entries(periods)) {
      // Remove negative energy generations
      Object.keys(aggregates[region][period].mix).forEach((energy: Energy) => {
        aggregates[region][period].mix[energy] = Math.max(0, aggregates[region][period].mix[energy]);
        aggregates[region][period].generatedTWh += aggregates[region][period].mix[energy];
      });
      if (aggregates[region][period].generatedTWh > 0) {
        // Normalization
        Object.keys(aggregates[region][period].mix).forEach(
          (energy: Energy) => (aggregates[region][period].mix[energy] /= aggregates[region][period].generatedTWh)
        );
        // Approximating imported TWh using a ratio to total energy generated
        aggregates[region][period].importedTWh =
          aggregates[country][period].importedTWh *
          (aggregates[region][period].generatedTWh / aggregates[country][period].generatedTWh);
      }
    }
  }
};

const fetchCanadianMix = async (aggregates: Aggregates) => {
  const data = await fetchToBuffer("https://www150.statcan.gc.ca/n1/tbl/csv/25100015-eng.zip");
  const zip = new AdmZip(data);
  const content = zip.getEntries().find(({ name }) => name === "25100015.csv");
  const stream = new PassThrough();
  stream.end(content.getData());
  let lines = 0;
  await processData(
    stream,
    ({ ref_date, geo, class_of_electricity_producer, type_of_electricity_generation, value = 0 }) => {
      const code = REGIONS.find(({ name }) => name === geo)?.subdivision;
      const period = ref_date.toString();
      if (
        code &&
        period >= "2019-01" &&
        class_of_electricity_producer === "Total all classes of electricity producer"
      ) {
        const region = `CA-${code}`;
        if (!aggregates[region]) aggregates[region] = {};
        if (!aggregates[region][period])
          aggregates[region][period] = {
            mix: { ...EMPTY_MIX },
            importedTWh: 0,
            generatedTWh: 0,
          };
        const generations: Partial<{ [k in keyof typeof IMPACTS]: number }> = {};
        if (type_of_electricity_generation === "Solar") generations["Solar"] = +value;
        if (type_of_electricity_generation === "Wind power turbine") generations["Wind"] = +value;
        if (type_of_electricity_generation === "Nuclear steam turbine") generations["Nuclear"] = +value;
        if (type_of_electricity_generation === "Hydraulic turbine") generations["Hydro"] = +value;
        if (type_of_electricity_generation === "Total electricity production from combustible fuels") {
          // Approximating energy breakdown from country energy mix
          const fossilFuelRatio = Object.entries(aggregates["CA"][period].mix)
            .filter(([energy]) => FOSSIL_FUELS.includes(energy as any))
            .reduce((a, [, v]) => a + v, 0);
          for (const energy of FOSSIL_FUELS)
            generations[energy] = (+value * aggregates["CA"][period].mix[energy]) / fossilFuelRatio;
        }
        for (let [variable, value] of Object.entries(generations)) {
          value /= 1000000; // MWh -> TWh
          aggregates[region][period].mix[variable as keyof Mix<Energy>] += value;
        }
        lines++;
      }
    }
  );
  finalizeSubdivisionMix(aggregates, "CA");
  process.stdout.write(`${lines} lines processed\n`);
};

const fetchUSMix = async (aggregates: Aggregates) => {
  const FUEL_TYPES: Record<string, Energy> = {
    BIO: "Bioenergy",
    COW: "Coal",
    NGO: "Gas",
    HYC: "Hydro",
    HPS: "Hydro",
    NUC: "Nuclear",
    PET: "Other Fossil",
    OTH: "Other Fossil",
    GEO: "Other Renewables",
    SUN: "Solar",
    WND: "Wind",
  };
  const API_KEY = "sEvGqi4nirqeQq5PUiwD5fk4aUm6U5ljGt6cuGZO";
  const fueltypeid = Object.keys(FUEL_TYPES);
  const location = REGIONS.filter(({ "alpha-2": a2, type }) => a2 === "US" && type === "subdivision").map(
    ({ subdivision }) => subdivision
  );
  let data;
  let offset = 0;
  do {
    const response = await fetch(
      `https://api.eia.gov/v2/electricity/electric-power-operational-data/data/?api_key=${API_KEY}`,
      {
        headers: {
          // The EIA gateway answers 403 to the default "node" user agent, but accepts this form.
          "user-agent": `node.js/${process.versions.node}`,
          "x-params": JSON.stringify({
            frequency: "monthly",
            data: ["generation"],
            facets: {
              sectorid: ["99"],
              fueltypeid,
              location,
            },
            sort: [
              { column: "period", direction: "asc" },
              { column: "location", direction: "asc" },
              { column: "fueltypeid", direction: "asc" },
            ],
            start: "2019-01",
            end: null,
            offset,
            length: 5000,
          }),
        },
      }
    );
    if (!response.ok) throw new Error(`EIA request failed with status code ${response.status}`);
    ({
      response: { data },
    } = (await response.json()) as any);
    offset += data.length;
    for (const { period, location, fueltypeid, generation } of data) {
      const region = `US-${location}`;
      if (!aggregates[region]) aggregates[region] = {};
      if (!aggregates[region][period])
        aggregates[region][period] = {
          mix: { ...EMPTY_MIX },
          importedTWh: 0,
          generatedTWh: 0,
        };
      aggregates[region][period].mix[FUEL_TYPES[fueltypeid]] += generation / 1000;
    }
  } while (data.length);
  finalizeSubdivisionMix(aggregates, "US");
  process.stdout.write(`${offset} lines processed\n`);
};

const exportFactorsAndMixes = (aggregates: Aggregates) => {
  process.stdout.write(`Exporting factors and mixes...\n`);
  const exports: {
    name: string;
    group: string[];
    filter: (region: string) => boolean;
    data: Record<string, any>;
  }[] = [
    { name: "world-yearly", group: ["year"], filter: isCountry, data: {} },
    { name: "continent-yearly", group: ["continent", "year"], filter: isCountry, data: {} },
    { name: "country-yearly", group: ["country", "year"], filter: isCountry, data: {} },
    {
      name: "subdivision-yearly",
      group: ["subdivision", "year"],
      filter: isSubdivision,
      data: {},
    },
    { name: "world-monthly", group: ["period"], filter: isCountry, data: {} },
    { name: "continent-monthly", group: ["continent", "period"], filter: isCountry, data: {} },
    { name: "country-monthly", group: ["country", "period"], filter: isCountry, data: {} },
    {
      name: "subdivision-monthly",
      group: ["subdivision", "period"],
      filter: isSubdivision,
      data: {},
    },
  ];
  for (let year = MIN_YEAR; year <= CURRENT_YEAR; year++) {
    const lastMonth = year === CURRENT_YEAR ? CURRENT_MONTH - 1 : 11;
    for (let month = 0; month <= lastMonth; month++) {
      const period = new Date(Date.UTC(year, month, 1)).toISOString().substring(0, 7);
      for (const exp of exports) {
        for (const region of Object.keys(aggregates).filter(exp.filter)) {
          const { continent: code } = REGIONS.find(({ "alpha-2": alpha2 }) => alpha2 === region) ?? {};
          const continent = REGIONS.filter(({ type }) => type === "continent").find(
            ({ continent }) => continent === code
          )?.name;
          const group = exp.group.reduce(
            (acc, key) => ({ ...acc, [key]: { year, period, continent, country: region, subdivision: region }[key] }),
            {}
          );
          const key = Object.entries(group)
            .sort(([a, _], [b, __]) => a.localeCompare(b))
            .map(([_, v]) => v)
            .join("-");
          const { generatedTWh, importedTWh } = aggregates[region][period];
          const weight = generatedTWh + importedTWh;
          exp.data[key] = {
            group,
            ...combine({
              target: exp.data[key] ?? EMPTY_MIX,
              source: aggregates[region][period].mix,
              sourceCoeff: weight,
            }),
            weight: (exp.data[key]?.weight ?? 0) + weight,
          };
        }
      }
    }
  }
  for (const exp of exports) {
    const mixes = {
      global: new Array<Record<string, any>>(),
      green: new Array<Record<string, any>>(),
    };
    const impacts = {
      global: new Array<Record<string, any>>(),
      green: new Array<Record<string, any>>(),
    };
    for (const { group, weight, ...mix } of Object.keys(exp.data)
      .sort()
      .map((k) => exp.data[k])) {
      const globalMix = { ...group, ...mix };
      const greenMix = { ...group, ...mix };
      // Mix normalization
      for (const energy of ENERGIES) {
        globalMix[energy] = mix[energy] / weight;
        if (GREEN_ENERGIES.includes(energy as GreenEnergy)) greenMix[energy] = globalMix[energy];
        else delete greenMix[energy];
      }
      mixes.global.push(globalMix);
      // Green mix normalization
      const greenRatio = GREEN_ENERGIES.reduce((a, v) => a + greenMix[v], 0);
      // A renewable-only mix cannot be inferred when no renewable generation is present.
      for (const energy of GREEN_ENERGIES)
        greenMix[energy] = greenRatio === 0 ? null : greenMix[energy] / greenRatio;
      mixes.green.push(greenMix);
      // Global energy impacts
      impacts.global.push(
        ENERGIES.reduce(
          (target, energy) =>
            combine({
              target,
              source: IMPACTS[energy],
              sourceCoeff: globalMix[energy],
            }),
          { ...group, ...EMPTY_IMPACTS }
        )
      );
      // Green energy impacts
      impacts.green.push(
        GREEN_ENERGIES.reduce(
          (target, energy) =>
            combine({
              target,
              source: IMPACTS[energy],
              sourceCoeff: globalMix[energy],
            }),
          { ...group, ...EMPTY_IMPACTS }
        )
      );
      ENERGIES.forEach(
        (energy) =>
          (mixes.global[mixes.global.length - 1][energy] = roundRatio(mixes.global[mixes.global.length - 1][energy]))
      );
      GREEN_ENERGIES.forEach(
        (energy) =>
          (mixes.green[mixes.green.length - 1][energy] =
            greenMix[energy] === null ? null : roundRatio(greenMix[energy]))
      );
      Object.keys(EMPTY_IMPACTS).forEach(
        (impact) =>
          (impacts.global[impacts.global.length - 1][impact] = roundNumber(
            impacts.global[impacts.global.length - 1][impact]
          ))
      );
      Object.keys(EMPTY_IMPACTS).forEach(
        (impact) =>
          (impacts.green[impacts.green.length - 1][impact] = roundNumber(
            impacts.green[impacts.green.length - 1][impact]
          ))
      );
      if (greenRatio === 0) {
        for (const impact of Object.keys(EMPTY_IMPACTS)) impacts.green[impacts.green.length - 1][impact] = null;
      }
    }
    writeFileSync(`./data/mix/${exp.name}.json`, JSON.stringify(groupBy(mixes.global, exp.group), null, 2));
    exportToCsv(`./data/mix/${exp.name}.csv`, mixes.global);
    writeFileSync(`./data/mix/${exp.name}-green.json`, JSON.stringify(groupBy(mixes.green, exp.group), null, 2));
    exportToCsv(`./data/mix/${exp.name}-green.csv`, mixes.green);
    writeFileSync(`./data/factor/${exp.name}.json`, JSON.stringify(groupBy(impacts.global, exp.group), null, 2));
    exportToCsv(`./data/factor/${exp.name}.csv`, impacts.global);
    writeFileSync(`./data/factor/${exp.name}-green.json`, JSON.stringify(groupBy(impacts.green, exp.group), null, 2));
    exportToCsv(`./data/factor/${exp.name}-green.csv`, impacts.green);
  }
};

const generateFactors = async () => {
  // Data aggregation
  const aggregates: Aggregates = {};
  process.stdout.write(
    `Generating world, continent and country energy mix between ${MIN_YEAR}-01 and ${CURRENT_YEAR}-${(CURRENT_MONTH + 1)
      .toString()
      .padStart(2, "0")}...\n`
  );
  await fetchWorldMix(aggregates);
  await sanitizeData(aggregates);
  process.stdout.write(`Generating canada province energy mix...`);
  await fetchCanadianMix(aggregates);
  process.stdout.write(`Generating US states energy mix...`);
  await fetchUSMix(aggregates);
  await sanitizeData(aggregates);
  let updates = 0;
  process.stdout.write(`Taking energy imports into account... `);
  for (const [region, periods] of Object.entries(aggregates).filter(([region, _]) => isCountry(region))) {
    for (const [period, data] of Object.entries(periods)) {
      const { importedTWh, generatedTWh } = data;
      if (importedTWh > 0) {
        const countryContribution = generatedTWh / (generatedTWh + importedTWh);
        const continentContribution = importedTWh / (generatedTWh + importedTWh);
        const continentAggregate = aggregates[COUNTRY_EMBER_REGIONS[region]][period];
        data.mix = combine({
          target: data.mix ?? EMPTY_MIX,
          targetCoeff: countryContribution,
          source: continentAggregate.mix,
          sourceCoeff: continentContribution,
        });
        updates++;
      }
    }
  }
  process.stdout.write(`${updates} updates\n`);
  exportFactorsAndMixes(aggregates);
  const legacy: LegacyElectricitySnapshot = JSON.parse(readFileSync("sources/ember-legacy-territories.json", "utf8"));
  const provenance = restoreLegacyElectricity(Object.keys(aggregates), legacy, exportToCsv);
  console.log(`Preserved historical electricity references: ${Object.keys(provenance.territories).join(", ") || "none"}`);
};

const generateCountries = async () => {
  process.stdout.write(`Computing geographic data...\n`);
  // Continents
  const continents = REGIONS.filter(({ type }) => type === "continent")
    .map(({ continent: code, name }) => ({ code, name }))
    .sort((a, b) => a.code.localeCompare(b.code));
  // Countries
  const countries = REGIONS.filter(({ type }) => type === "country")
    .map(({ "alpha-3": a3, "alpha-2": a2, name, continent }) => ({
      name,
      "alpha-3": a3,
      "alpha-2": a2,
      continent: continents.find(({ code }) => code === continent)?.name,
    }))
    .sort((a, b) => a["alpha-2"].localeCompare(b["alpha-2"]));
  // Distances
  const countryToCountry = [];
  const regionToRegion = [];
  const userToDatacenter = [];
  for (const origin of REGIONS) {
    for (const destination of REGIONS) {
      const distance = computeDistance(origin, destination);
      // country to country distance
      if (origin.type === destination.type && origin.type === "country") {
        countryToCountry.push({ origin: origin["alpha-2"], destination: destination["alpha-2"], distance });
      }
      // region to region distance
      if (origin.type !== "continent" && destination.type !== "continent") {
        regionToRegion.push({
          origin: origin.type === "country" ? origin["alpha-2"] : `${origin["alpha-2"]}-${origin.subdivision}`,
          destination:
            destination.type === "country"
              ? destination["alpha-2"]
              : `${destination["alpha-2"]}-${destination.subdivision}`,
          distance,
        });
      }
    }
    // user to datacenter distance
    if (origin.type !== "continent") {
      const distance = Math.round(Math.sqrt(origin.area / Math.PI) * Math.pow(10, 3)) / Math.pow(10, 3);
      userToDatacenter.push({
        "alpha-2": origin.type === "country" ? origin["alpha-2"] : `${origin["alpha-2"]}-${origin.subdivision}`,
        distance,
      });
    }
  }
  process.stdout.write(`Exporting geographic data...\n`);
  exportToCsv(`./data/country/regions.csv`, REGIONS, [
    "continent",
    "alpha-2",
    "alpha-3",
    "subdivision",
    "name",
    "type",
    "area",
    "lat",
    "lon",
  ]);
  writeFileSync(`./data/country/continents.json`, JSON.stringify(continents, null, 2));
  exportToCsv(`./data/country/continents.csv`, continents);
  writeFileSync(`./data/country/countries.json`, JSON.stringify(countries, null, 2));
  exportToCsv(`./data/country/countries.csv`, countries);
  writeFileSync(
    `./data/country/country-to-country-distances.json`,
    JSON.stringify(
      countryToCountry.reduce<Record<string, number>>((a, { origin, destination, distance }) => {
        a[`${origin}${destination}`] = distance;
        return a;
      }, {}),
      null,
      2
    )
  );
  exportToCsv(`./data/country/country-to-country-distances.csv`, countryToCountry);
  writeFileSync(
    `./data/country/region-to-region-distances.json`,
    JSON.stringify(
      regionToRegion.reduce<Record<string, number>>((a, { origin, destination, distance }) => {
        a[`${origin}${destination}`] = distance;
        return a;
      }, {}),
      null,
      2
    )
  );
  exportToCsv(`./data/country/region-to-region-distances.csv`, regionToRegion);
  writeFileSync(
    `./data/country/user-to-datacenter-distances.json`,
    JSON.stringify(
      userToDatacenter.reduce<Record<string, number>>((a, { "alpha-2": a2, distance }) => {
        a[a2] = distance;
        return a;
      }, {}),
      null,
      2
    )
  );
  exportToCsv(`./data/country/user-to-datacenter-distances.csv`, userToDatacenter);
};

const generateClouds = async () => {
  process.stdout.write(`Exporting cloud data...\n`);
  for (const cloud of CLOUDS) {
    const data = JSON.parse(readFileSync(`./data/cloud/${cloud}-regions.json`, "utf-8"));
    for (const record of data) validateFieldAssessments(record, "regions");
    exportToCsv(`./data/cloud/${cloud}-regions.csv`, data, [
      "id",
      "name",
      "provider",
      "lat",
      "lon",
      "location",
      "country",
      "subdivision",
      "pue",
      "wue",
      "ref",
    ]);
    const vms = JSON.parse(readFileSync(`./data/cloud/${cloud}-vms.json`, "utf-8"));
    for (const record of vms) validateFieldAssessments(record, "vms");
    exportToCsv(`./data/cloud/${cloud}-vms.csv`, vms, [
      "id",
      "family",
      "name",
      "category",
      "vcpus",
      "memory",
      "ssd",
      "hdd",
      "cpu",
      "accelerators",
      "accelerator",
      "embodied",
      "embodied_allocated",
      "host",
      "host_instances",
    ]);
    const hosts = JSON.parse(readFileSync(`./data/cloud/${cloud}-hosts.json`, "utf-8"));
    for (const record of hosts) validateFieldAssessments(record, "hosts");
    exportToCsv(`./data/cloud/${cloud}-hosts.csv`, hosts.map((host: Record<string, any>) => ({
      ...host,
      sources: (host.sources as string[]).join(" | "),
      assumptions: (host.assumptions as string[]).join(" | "),
    })), [
      "id", "provider", "name", "basis", "method", "vcpus", "memory", "sockets", "cpu",
      "ssd_count", "hdd_count", "ssd_capacity", "hdd_capacity", "accelerator", "accelerators",
      "accelerator_memory", "embodied", "sources", "assumptions",
    ]);
  }
  const accelerators = JSON.parse(readFileSync(`./data/cloud/accelerators.json`, "utf-8"));
  for (const record of accelerators) validateFieldAssessments(record, "accelerators");
  exportToCsv(`./data/cloud/accelerators.csv`, accelerators, [
    "id",
    "type",
    "manufacturer",
    "serie",
    "model",
    "platform",
    "cores",
    "memory",
    "tdp",
    "process",
    "die",
    "transistors",
  ]);
  const cpus = JSON.parse(readFileSync(`./data/cloud/cpus.json`, "utf-8"));
  for (const record of cpus) validateFieldAssessments(record, "cpus");
  exportToCsv(`./data/cloud/cpus.csv`, cpus, [
    "id",
    "manufacturer",
    "serie",
    "model",
    "architecture",
    "platform",
    "cores",
    "threads",
    "tdp",
    "process",
    "die",
    "transistors",
    "smp",
  ]);
};

const generateAi = async () => {
  process.stdout.write(`Exporting AI data...\n`);
  const models = JSON.parse(readFileSync(`./data/ai/models.json`, "utf-8"));
  for (const record of models) validateFieldAssessments(record, "models");
  const toCsvList = (values?: string[]) => (values?.length ? values.join("|") : "");

  const rows = models.map((model: any) => ({
    name: model.name,
    vendor: model.vendor,
    open: model.open,
    type: model.type,
    architecture: model.architecture,
    parameters_active: model.parameters?.active,
    parameters_total: model.parameters?.total,
    context: model.context,
    corpus: model.corpus,
    dimension: model.dimension,
    hidden_dimension: model.hidden_dimension,
    input: toCsvList(model.input),
    output: toCsvList(model.output),
    reasoning: model.reasoning,
    tools: model.tools,
    sources: toCsvList(model.sources),
    estimated: toCsvList(Object.keys(model.fields ?? {}).filter((field) => model.fields[field] === "estimated")),
  }));

  exportToCsv(`./data/ai/models.csv`, rows, [
    "name",
    "vendor",
    "open",
    "type",
    "architecture",
    "parameters_active",
    "parameters_total",
    "context",
    "corpus",
    "dimension",
    "hidden_dimension",
    "input",
    "output",
    "reasoning",
    "tools",
    "sources",
    "estimated",
  ]);
};

export { computeDistance, roundNumber, exportToCsv, exportFactorsAndMixes, generateCountries, generateClouds, generateAi, fetchWorldMix, processData };

const main = async () => {
  const start = Date.now();
  await generateAi();
  await generateClouds();
  await generateCountries();
  await generateFactors();
  await generateReferenceFactors();
  console.log(`Done in ${Math.round((Date.now() - start) / 1000)}s`);
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
