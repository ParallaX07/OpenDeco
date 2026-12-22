import { describe, expect, it } from "vite-plus/test";
import { lookupVendor, parseVendorList, PRIVATE_ADDRESS, vendorOf } from "./vendor.ts";

const list = parseVendorList("Big Block\t001BC5\nSmall Maker\t001BC5A\nTiny Maker\t001BC5A12\n");

describe("vendor lookup", () => {
  it("takes the longest registered prefix, whatever the MAC's form", () => {
    expect(lookupVendor("00-1B-C5-A1-23-45", list)).toBe("Tiny Maker");
    expect(lookupVendor("00:1b:c5:a9:00:00", list)).toBe("Small Maker");
    expect(lookupVendor("001BC5000000", list)).toBe("Big Block");
    expect(lookupVendor("00-1B-C6-00-00-00", list)).toBeNull();
  });

  it("calls a locally administered MAC a private address, never a vendor", () => {
    const wrong = parseVendorList("Wrong\t021BC5\n");
    for (const mac of ["02-1B-C5-00-00-01", "06-00-00-00-00-01", "DA-A1-19-00-00-01"]) {
      expect(lookupVendor(mac, wrong)).toBe(PRIVATE_ADDRESS);
    }
  });

  it("is null for anything that is not a MAC", () => {
    expect(lookupVendor("MAC-00000013", list)).toBeNull();
    expect(lookupVendor("", list)).toBeNull();
  });

  it("reads the bundled IEEE list", () => {
    expect(vendorOf("B8-27-EB-00-00-01")).toMatch(/Raspberry Pi/);
  });
});
