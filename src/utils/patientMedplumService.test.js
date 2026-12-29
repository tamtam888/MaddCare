import { beforeEach, describe, expect, it, vi } from "vitest";
import { medplum } from "../medplumClient";
import { APP_IDENTIFIER_SYSTEM, createIfMissing, ensureMedplumPatient, upsertPlayableMedia } from "./patientMedplumService";
import { ID_SYSTEM } from "./fhirPatient";

vi.mock("../medplumClient", () => ({medplum:{
  getAccessToken:vi.fn(),search:vi.fn(),createResource:vi.fn(),updateResource:vi.fn(),createBinary:vi.fn(),
}}));
vi.mock("./audioStorage", () => ({loadAudioBlob:vi.fn()}));
const p={idNumber:"synthetic-a",firstName:"Fixture"};
const remote={resourceType:"Patient",id:"remote-a",identifier:[{system:ID_SYSTEM,value:p.idNumber},{system:"urn:other",value:"fixture"}]};
const bundle=(...resources)=>({resourceType:"Bundle",type:"searchset",total:resources.length,entry:resources.map(resource=>({resource}))});
const key="synthetic-a:history:fixture";
const observation={resourceType:"Observation",identifier:[{system:APP_IDENTIFIER_SYSTEM,value:key}],subject:{reference:"Patient/remote-a"},status:"final"};
const mediaKey="synthetic-a:media:fixture";
const media={resourceType:"Media",id:"remote-media",identifier:[{system:APP_IDENTIFIER_SYSTEM,value:mediaKey}],subject:{reference:"Patient/remote-b"},content:{url:"Binary/synthetic"}};
beforeEach(()=>{
  vi.resetAllMocks();
  medplum.getAccessToken.mockReturnValue("synthetic-test-token");
  medplum.search.mockResolvedValue(bundle());
  medplum.createResource.mockImplementation(async resource=>({...resource,id:"created-fixture"}));
  medplum.updateResource.mockImplementation(async resource=>resource);
});
describe("Medplum patient link integrity",()=>{
  it("creates only after a verified empty search and uses the returned ID",async()=>{
    expect(await ensureMedplumPatient(p)).toBe("created-fixture");
    expect(medplum.search).toHaveBeenCalledWith("Patient",{identifier:ID_SYSTEM+"|"+p.idNumber,_count:2});
    expect(medplum.createResource).toHaveBeenCalledTimes(1);
  });
  it("revalidates the cached link without overwriting the patient",async()=>{
    medplum.search.mockResolvedValue(bundle(remote));
    expect(await ensureMedplumPatient({...p,medplumId:"remote-a"})).toBe("remote-a");
    expect(medplum.updateResource).not.toHaveBeenCalled();
  });
  it("refreshes the verified patient and preserves unrelated identifiers",async()=>{
    medplum.search.mockResolvedValue(bundle(remote));
    expect(await ensureMedplumPatient({...p,medplumId:"remote-a"},{refresh:true})).toBe("remote-a");
    expect(medplum.updateResource).toHaveBeenCalledWith(expect.objectContaining({id:"remote-a",identifier:remote.identifier}));
  });
  it.each([
    ["cached ID not found",bundle(),"remote-a"],
    ["cached ID differs",bundle(remote),"wrong-id"],
    ["wrong identifier",bundle({...remote,identifier:[{system:ID_SYSTEM,value:"synthetic-b"}]}),null],
    ["duplicate matches",bundle(remote,{...remote,id:"remote-b"}),null],
    ["next page",{...bundle(remote),link:[{relation:"next"}]},null],
    ["invalid response",{entry:[]},null],
    ["missing entries despite count",{...bundle(),total:1},null],
  ])("rejects %s without writing",async(_name,response,cached)=>{
    medplum.search.mockResolvedValue(response);
    await expect(ensureMedplumPatient({...p,medplumId:cached})).rejects.toThrow();
    expect(medplum.createResource).not.toHaveBeenCalled();
    expect(medplum.updateResource).not.toHaveBeenCalled();
  });
  it("does not reuse a cached ID after a network or permissions error",async()=>{
    medplum.search.mockRejectedValue(new Error("403"));
    await expect(ensureMedplumPatient({...p,medplumId:"remote-a"})).rejects.toThrow("lookup failed");
    expect(medplum.createResource).not.toHaveBeenCalled();
  });
  it("rejects a failed update instead of returning the existing ID",async()=>{
    medplum.search.mockResolvedValue(bundle(remote));
    medplum.updateResource.mockRejectedValue(new Error("403"));
    await expect(ensureMedplumPatient(p)).rejects.toThrow();
    expect(medplum.createResource).not.toHaveBeenCalled();
  });
});
describe("linked clinical resources",()=>{
  it("reuses an existing observation only for the same patient",async()=>{
    const existing={...observation,id:"remote-observation"};
    medplum.search.mockResolvedValue(bundle(existing));
    expect(await createIfMissing("Observation",APP_IDENTIFIER_SYSTEM,key,observation)).toEqual(existing);
    expect(medplum.createResource).not.toHaveBeenCalled();
  });
  it("rejects a matching identifier with a different subject",async()=>{
    medplum.search.mockResolvedValue(bundle({...observation,id:"remote-observation",subject:{reference:"Patient/remote-b"}}));
    await expect(createIfMissing("Observation",APP_IDENTIFIER_SYSTEM,key,observation)).rejects.toThrow("patient reference");
    expect(medplum.createResource).not.toHaveBeenCalled();
  });
  it("creates correctly linked clinical resources and rejects failed searches",async()=>{
    expect(await createIfMissing("Observation",APP_IDENTIFIER_SYSTEM,key,observation)).toMatchObject(observation);
    medplum.createResource.mockClear();
    medplum.search.mockRejectedValue(new Error("403"));
    await expect(createIfMissing("Observation",APP_IDENTIFIER_SYSTEM,key,observation)).rejects.toThrow();
    expect(medplum.createResource).not.toHaveBeenCalled();
  });
  it("does not reuse or modify another patient's existing media or upload a binary",async()=>{
    medplum.search.mockResolvedValue(bundle(media));
    await expect(upsertPlayableMedia("Patient/remote-a",mediaKey,"audio/webm","YQ==")).rejects.toThrow("patient reference");
    expect(medplum.updateResource).not.toHaveBeenCalled();
    expect(medplum.createBinary).not.toHaveBeenCalled();
  });
  it("uploads new media with the existing patient-linked security context",async()=>{
    medplum.createBinary.mockResolvedValue({id:"synthetic-binary"});
    const result=await upsertPlayableMedia("Patient/remote-a",mediaKey,"audio/webm","YQ==");
    expect(result.subject.reference).toBe("Patient/remote-a");
    expect(result.content.url).toBe("Binary/synthetic-binary");
    expect(medplum.createBinary).toHaveBeenCalledWith(expect.objectContaining({contentType:"audio/webm"}),{headers:{"X-Security-Context":"Media/created-fixture"}});
  });
  it("retains already linked media and avoids duplicate uploads",async()=>{
    const existing={...media,subject:{reference:"Patient/remote-a"}};
    medplum.search.mockResolvedValue(bundle(existing));
    expect(await upsertPlayableMedia("Patient/remote-a",mediaKey,"audio/webm","YQ==")).toEqual(existing);
    expect(medplum.createBinary).not.toHaveBeenCalled();
  });
});
