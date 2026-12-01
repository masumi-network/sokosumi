import {
  type CreateCompanyLeaveRequest,
  type CreateCompanyPersonRequest,
  type CreateCompanyRoundRequest,
  deleteCompanyLeaveById,
  deleteCompanyPeopleById,
  deleteCompanyRoundsById,
  getCompany,
  getCompanyLeaveExportCsv,
  getCompanyPeopleById,
  getCompanyProfile,
  type PutCompanyProfileRequest,
  patchCompanyPeopleById,
  patchCompanyRoundsById,
  postCompanyLeave,
  postCompanyPeople,
  postCompanyRounds,
  putCompanyProfile,
  type UpdateCompanyPersonRequest,
  type UpdateCompanyRoundRequest,
} from "@sokosumi/core-client";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";

function options() {
  return { client: getBrowserCoreClient(), throwOnError: true as const };
}

/** The Company tab's reads and writes, from the browser through Core. */
export const companyService = {
  async get() {
    return (await getCompany({ ...options() })).data.data;
  },
  async profile() {
    return (await getCompanyProfile({ ...options() })).data.data;
  },
  async putProfile(body: PutCompanyProfileRequest) {
    return (await putCompanyProfile({ ...options(), body })).data.data;
  },
  async addPerson(body: CreateCompanyPersonRequest) {
    return (await postCompanyPeople({ ...options(), body })).data.data;
  },
  async person(id: string) {
    return (await getCompanyPeopleById({ ...options(), path: { id } })).data
      .data;
  },
  async updatePerson(id: string, body: UpdateCompanyPersonRequest) {
    return (await patchCompanyPeopleById({ ...options(), path: { id }, body }))
      .data.data;
  },
  async removePerson(id: string) {
    await deleteCompanyPeopleById({ ...options(), path: { id } });
  },
  async addLeave(body: CreateCompanyLeaveRequest) {
    return (await postCompanyLeave({ ...options(), body })).data.data;
  },
  async removeLeave(id: string) {
    await deleteCompanyLeaveById({ ...options(), path: { id } });
  },
  async leaveCsv() {
    return (await getCompanyLeaveExportCsv({ ...options(), parseAs: "text" }))
      .data;
  },
  async addRound(body: CreateCompanyRoundRequest) {
    return (await postCompanyRounds({ ...options(), body })).data.data;
  },
  async updateRound(id: string, body: UpdateCompanyRoundRequest) {
    return (await patchCompanyRoundsById({ ...options(), path: { id }, body }))
      .data.data;
  },
  async removeRound(id: string) {
    await deleteCompanyRoundsById({ ...options(), path: { id } });
  },
};
