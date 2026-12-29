import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBoundMedplumClient } from "./boundMedplumClient";

const binding = {projectId:"project-a",membershipId:"membership-a",practitionerId:"practitioner-a",requestId:"request-a"};
const actor = {userId:"fixture-a",therapistId:"100000001",role:"therapist",medplumBinding:binding};
const details = {
  project:{resourceType:"Project",id:"project-a"},
  membership:{id:"membership-a",project:{reference:"Project/project-a"},profile:{reference:"Practitioner/practitioner-a"},admin:false},
  profile:{resourceType:"Practitioner",id:"practitioner-a"},
};
let raw, client, identity, epoch, token;
beforeEach(()=>{
  identity=actor; epoch=1; token="synthetic-token";
  raw={
    getAccessToken:vi.fn(()=>token),isAuthenticated:vi.fn(()=>true),
    get:vi.fn().mockResolvedValue(details),getProject:vi.fn(()=>details.project),
    getProjectMembership:vi.fn(()=>details.membership),getProfile:vi.fn(()=>details.profile),
    search:vi.fn().mockResolvedValue({entry:[]}),searchResources:vi.fn().mockResolvedValue([]),
    createResource:vi.fn().mockResolvedValue({id:"created"}),updateResource:vi.fn(),
    createBinary:vi.fn(),signOut:vi.fn().mockResolvedValue(undefined),processCode:vi.fn(),
    signInWithRedirect:vi.fn(),
  };
  client=createBoundMedplumClient(raw,{getIdentity:()=>identity,getEpoch:()=>epoch});
});

describe("bound Medplum client",()=>{
  it("uses fresh provider session details and forwards the approved request",async()=>{
    expect(client.isAuthenticated()).toBe(true);
    expect(await client.search("Patient",{_id:"fixture"})).toEqual({entry:[]});
    expect(raw.get).toHaveBeenCalledWith("auth/me",{cache:"no-cache"});
    expect(raw.search).toHaveBeenCalledWith("Patient",{_id:"fixture"},{cache:"no-cache"});
  });
  it.each([null,{...actor,medplumBinding:null},{...actor,role:"system_admin"}])("denies missing or non-clinical binding",async value=>{
    identity=value;
    expect(client.isAuthenticated()).toBe(false);
    expect(client.getAccessToken()).toBeUndefined();
    expect(client.getProfile()).toBeUndefined();
    await expect(client.createResource({resourceType:"Patient"})).rejects.toThrow();
    await expect(client.signInWithRedirect()).rejects.toThrow();
    expect(raw.get).not.toHaveBeenCalled();
    expect(raw.createResource).not.toHaveBeenCalled();
  });
  it.each([
    {...details,project:{id:"other"}},
    {...details,project:{...details.project,superAdmin:true}},
    {...details,membership:{...details.membership,id:"other"}},
    {...details,membership:{...details.membership,project:{reference:"Project/other"}}},
    {...details,membership:{...details.membership,profile:{reference:"Practitioner/other"}}},
    {...details,profile:{resourceType:"Patient",id:"practitioner-a"}},
    {...details,membership:{...details.membership,admin:true}},
  ])("rejects mismatching live session details despite cached profile",async value=>{
    raw.get.mockResolvedValue(value);
    await expect(client.search("Patient")).rejects.toThrow();
    expect(raw.search).not.toHaveBeenCalled();
  });
  it("permits verified clinical administrator with matching membership",async()=>{
    identity={...actor,role:"admin"};
    raw.get.mockResolvedValue({...details,membership:{...details.membership,admin:true}});
    expect(await client.createResource({resourceType:"Patient"})).toEqual({id:"created"});
  });
  it("denies a provider failure and a token change during verification",async()=>{
    raw.get.mockRejectedValueOnce(new Error("offline"));
    await expect(client.search("Patient")).rejects.toThrow();
    raw.get.mockImplementationOnce(async()=>{token="different";return details;});
    await expect(client.createResource({resourceType:"Patient"})).rejects.toThrow();
    expect(raw.search).not.toHaveBeenCalled();
    expect(raw.createResource).not.toHaveBeenCalled();
  });
  it("rejects results across a MedicalCare logout or account switch and locks further calls until reload",async()=>{
    raw.search.mockImplementationOnce(async()=>{epoch++;identity={...actor,userId:"fixture-b"};return {entry:[{resource:{id:"fixture-private"}}]};});
    await expect(client.search("Patient")).rejects.toThrow();
    expect(client.isAuthenticated()).toBe(false);
    await expect(client.createBinary({data:"fixture"})).rejects.toThrow();
    expect(raw.createBinary).not.toHaveBeenCalled();
  });
  it("does not send a write if the MedicalCare account changes while checking provider identity",async()=>{
    raw.get.mockImplementationOnce(async()=>{epoch++;identity=null;return details;});
    await expect(client.updateResource({resourceType:"Patient",id:"fixture"})).rejects.toThrow();
    expect(raw.updateResource).not.toHaveBeenCalled();
  });
  it("permits logout after local lock and coalesces simultaneous requests",async()=>{
    identity=null;
    await Promise.all([client.signOut(),client.signOut()]);
    expect(raw.signOut).toHaveBeenCalledTimes(1);
  });
  it("validates OAuth completion before returning it",async()=>{
    raw.processCode.mockResolvedValue("fixture");
    raw.get.mockResolvedValue({...details,profile:{resourceType:"Practitioner",id:"wrong"}});
    await expect(client.processCode("fixture-code")).rejects.toThrow();
  });
});
