import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { PROJECT_ROOT } from './helpers.ts';
import { typescriptAdapter } from '../src/adapters/typescript/adapter.ts';
import { manifestConstraint } from '../src/app/adapters.ts';
import { sha256 } from '../src/core/hash.ts';
import type {
  PackageManagerName,
  ProjectFacts,
  RenderContext,
  SelectionOptions,
  TemplateDefinition,
} from '../src/core/types.ts';

const CONTEXT_NAMES = ['pnpm-enforce', 'npm-report', 'pnpm-ratchet'] as const;

const TEMPLATE_PINS: Record<string, { version: number; sha256: string }> = {
  'ts/ratchet-wrapper': {
    version: 3,
    sha256: '3aa7604d190127af776df0f679a1e17ff7ff3ae3d9fbadd49cf244acd6390603',
  },
  'ts/architecture-config': {
    version: 1,
    sha256: 'c6c3aea11679aaca9f436973c5ca308131dffe5e6758f52fb544b443e42d51e1',
  },
  'ts/architecture': {
    version: 1,
    sha256: '1d1e35217c664890ed25df9b33c85353b1df6fdefc76d58633dc3aa1220cc0f1',
  },
  'ts/architecture-fixture-config': {
    version: 1,
    sha256: '9fc3af8ab7bb5bc8f3cc48ade3c7db05acf78fd8749fec2adda5c8d5ffc13f33',
  },
  'ts/architecture-good-core': {
    version: 1,
    sha256: 'b25518e7c7dd97839c0d9a0b1d015bd44832fb5f6eeea0d827844bdaf33184f5',
  },
  'ts/architecture-good-app': {
    version: 1,
    sha256: '2e9ef7a1846a72c17c49c9f51daf52fd357dce42f55a7c796abbcbf2b0fbdb85',
  },
  'ts/architecture-bad-core': {
    version: 1,
    sha256: '6a704405163734e65c4f9a37ec041e6b9809752d60124ce78c803ae4b2f1b727',
  },
  'ts/architecture-bad-app': {
    version: 1,
    sha256: '6b6552d8bb3b616412428ac17de040bba231f80091b432d2c86fee7f60fb2cad',
  },
  'ts/no-explicit-any-config': {
    version: 1,
    sha256: '31824c84c194e90d122e8df9454bc9098a5854c57dd56bc93bc81e5b4e4707c8',
  },
  'ts/no-explicit-any-good': {
    version: 1,
    sha256: 'c55e704c5b9fd7a02e4c405a694e8561674fa23c680751ced8e33be6aadceab3',
  },
  'ts/no-explicit-any-bad': {
    version: 1,
    sha256: 'af3b4f402d917c985f8d66065a39de6290e16f0f7560abb7021a975b73a7e481',
  },
  'repo/check-sprint-evidence': {
    version: 1,
    sha256: 'd8d47649d4582fb4a1ca60c460ae5a4c885be2fdb9caaaaaea32fce32c9bb5c2',
  },
  'repo/sprint-readme': {
    version: 1,
    sha256: '97d1adcd14f44fcdfb5c47a3e2ba90f07a218c0fbf4f42459a5533f1d81e949a',
  },
  'repo/sprint-example-contract': {
    version: 1,
    sha256: '603a2fb83f00447d1576c77612719dc9a95d8a19c79a4fe4b08ad75c99ddabd6',
  },
  'repo/sprint-example-evaluation': {
    version: 1,
    sha256: 'f4af6883b8477d3135978096c67c860f1317534ed41bbf6f77d9893b11695122',
  },
  'repo/sprint-fixture-good-contract': {
    version: 1,
    sha256: '440ab840f0a456e5c47116b52a82f66fe9a3bf37dbea23ad81b23afaf329faed',
  },
  'repo/sprint-fixture-good-evaluation': {
    version: 1,
    sha256: '55856b61e58291580e76962dd262e1a2ba1d3dee4331d8e6dae03a2a7f498d5d',
  },
  'repo/sprint-fixture-bad-contract': {
    version: 1,
    sha256: '5856f7a28243387213fc75953a34f3958d8fce64b99744df99d0db239b0a0b45',
  },
  'repo/sprint-fixture-bad-evaluation': {
    version: 1,
    sha256: '82c1f0429eccbbb94cd4fe0992434149f2a9f4e8b6e3ce9e0a58bb298665c36e',
  },
  'repo/agents-md': {
    version: 1,
    sha256: '90eacc5cbef8859747f45fe966bffa2fd8df1b3e35ba38142f9566d820be95cf',
  },
  'ts/playwright-harness-config': {
    version: 1,
    sha256: 'b5b02e88507fce3c9b2d988bd1fcb8b7dc2e3d933646ac1e0e2c5c109fd9eb39',
  },
  'ts/playwright-example-spec': {
    version: 1,
    sha256: '5a4a1781d77bf985c1789aaa5a1e4e0dd7891b7e85b2bd9a84007ad22d58d225',
  },
  'ts/playwright-fixture-config': {
    version: 1,
    sha256: '6fcc7361d90b17fc2a7dba194d283b653397c670899f8756b4763bd4679bf955',
  },
  'ts/playwright-fixture-server': {
    version: 1,
    sha256: 'a8edf3438ef6a8515cdd663c24375c006c94ec09f7cfa2d6160069a4e942aa6a',
  },
  'ts/playwright-fixture-good': {
    version: 1,
    sha256: '02a4f8a740969c6ecac491f4ebd8f7f525c0b2a7d6b13c6cd4e2b95e6cd5d358',
  },
  'ts/playwright-fixture-bad': {
    version: 1,
    sha256: 'dbfd2e90ff07be49cd597bb8ffeb84ce6417b160f9620dfdf98645b336211b60',
  },
  'repo/pr-template': {
    version: 1,
    sha256: 'e65d8fff90f8f738792eb36f506987b00c60e28171a572e9122a19498ae6dd58',
  },
  'repo/pr-ai-declaration': {
    version: 1,
    sha256: '9484d4e26417c6397df7028c9564259bae23c27d1d34e2a9538af5ff2881ea74',
  },
  'repo/issue-template-bug': {
    version: 1,
    sha256: '6574538b8161132a2f3678e1bcf9f4def47ac2170c1cb507cd2241dff4bd864c',
  },
  'repo/issue-template-feature': {
    version: 1,
    sha256: 'bcdc8ed6147d70fd7cf6f6f1dbba30832f1ef982257c0c5713e6c2c4a81f462b',
  },
  'repo/issue-template-config': {
    version: 1,
    sha256: 'd24e9294f53263c861879d50225c9073089d063353ab8088d51244e8d129d3fb',
  },
  'repo/dependabot': {
    version: 1,
    sha256: '3a6d1ca743654ed6837aec781fd5ee8cfcd678d3f2de829b5b5a98ef04c2b3df',
  },
  'repo/github-agents-md': {
    version: 1,
    sha256: '147ad6499aaa49e09a9aa580230b3554b738ed4192a9cea6c3970f3e4965b776',
  },
  'repo/check-agents-md': {
    version: 1,
    sha256: '482a9a31f1a0a0e0790387dfb290e3075ec203f8b8d43b4ed1ee25ec3686dffc',
  },
  'repo/agents-md-good': {
    version: 1,
    sha256: 'cbc686ffc2af5b43850e73692ae55f1b92768e995f2520a80fa3fec66c2dcea0',
  },
  'repo/agents-md-bad': {
    version: 1,
    sha256: '652922e27a8ba7f9a2b5b61334cb4e566470e19a684134bd43eae65825fa53f2',
  },
  'ts/oxlint': {
    version: 2,
    sha256: 'a29c8365932fb8790c3aaebacaff63d5a15abed31180386e61979ead0a1098ee',
  },
  'ts/prettier': {
    version: 1,
    sha256: 'b845544b1204cef790a0142147b9afb69ca29f616e4787c15dca8632b432d3fa',
  },
  'ts/prettier-ignore': {
    version: 3,
    sha256: 'ff5f277f1d733bc0ed5a7d14e0d99fb33558e298a5a766ec5a774bb777f43204',
  },
  'ts/tsconfig': {
    version: 1,
    sha256: 'e214e159c9f319ad65f502bc2b315cb2a37a54d2fb6d07b09965071e35dd43bc',
  },
  'ts/vitest': {
    version: 1,
    sha256: 'dfee6120f10578178c016ff41bc01257effd60e4974e3de0b77916e150913e6c',
  },
  'ts/no-empty-catch': {
    version: 1,
    sha256: 'd78d29a41a21a4a179018e6941e4aecdc34cda49c95da400ca5cc166bb542273',
  },
  'ts/no-empty-catch-good': {
    version: 1,
    sha256: '7a16d344b21723703417b15b79fcd2e32a6db440d5b08fe09bdec71a6b6ce94a',
  },
  'ts/no-empty-catch-bad': {
    version: 1,
    sha256: '621453c6962b10f91eb1744653269d583ea7496d94dbfd3025771af1d3194ee2',
  },
  'ts/no-unknown-cast': {
    version: 2,
    sha256: 'b6bbe64676e3b1bf0e3390021251a07ca4284308aac883dab677e9592a16b62e',
  },
  'ts/no-unknown-cast-good': {
    version: 2,
    sha256: '8118b986a16e43d1baccd7fff2f6798e70014359f9f8bed441e44bf23b815537',
  },
  'ts/no-unknown-cast-bad': {
    version: 2,
    sha256: 'dc203c60441c4ad28c128bc4f92621766bec14c641905e5cb3052ad735719ce3',
  },
  'ts/lint-fixture-good': {
    version: 1,
    sha256: '7155e263f9df9ab6d97686d4d7284f09cba801c7b2bccc8a7e7403e4c9e87814',
  },
  'ts/lint-fixture-bad': {
    version: 1,
    sha256: '4e2ffaa20bd3d17f42482783e5725f7991c30b62d527df93d3f406745382ead4',
  },
  'ts/format-fixture-good': {
    version: 1,
    sha256: '48d14e8301343899afca1d2731008505217e0f53ec340ea5dcffd49441af0916',
  },
  'ts/format-fixture-bad': {
    version: 1,
    sha256: 'cbd9f2c4f103f2d1694ccfadb295a548e8ce4b797ccc62137adf1a89703ec707',
  },
  'ts/format-fixture-ignore': {
    version: 1,
    sha256: 'c0b1325703152ff8b903a47caae6c2a1b3ea79a55d83ec500a3508fb51df9161',
  },
  'ts/typecheck-fixture-good': {
    version: 1,
    sha256: 'f28df80ea13286a2a9385d87c93727f1fe72b886ab796841a17cb4d64bc3365a',
  },
  'ts/typecheck-fixture-bad': {
    version: 1,
    sha256: 'f3749285256ee3a1d36900067aa88d72ce6d72c7182a72ecdd752fcf28f4f997',
  },
  'ts/typecheck-fixture-config-good': {
    version: 1,
    sha256: 'c198a491f4d160957a502972229ef471c03c131eaace74a929251ad03991d651',
  },
  'ts/typecheck-fixture-config-bad': {
    version: 1,
    sha256: 'c494614eaa66acfb98adf40dfc2827564c186997b50118386c558cace9ccc9b1',
  },
  'ts/test-fixture-good': {
    version: 1,
    sha256: '080a480a1d716d038ebc08c6d16c50a9c0f2e7616096b8d7b771d0987af07a5a',
  },
  'ts/test-fixture-bad': {
    version: 1,
    sha256: '419b4b2c1bd4423084f6dc97a35b466f935b4eb577855fce932c1a1e8d2a08db',
  },
  'ts/test-fixture-config-good': {
    version: 3,
    sha256: 'd59c7eeee3b9d328a8f85561f2daf2e8acda6dfb6cdb4dbea5ed270fb6d21244',
  },
  'ts/test-fixture-config-bad': {
    version: 3,
    sha256: '6503620c0985333b587dd0186f702871e54f436baf19671776562b3e9d40414c',
  },
  'ts/coverage-fixture-good': {
    version: 1,
    sha256: 'de0f128e4be57d0ed320c54ff5471322e02080b5c41e49e095a86adeff2c3682',
  },
  'ts/coverage-fixture-good-test': {
    version: 1,
    sha256: '177d2d2bd26decbe456e27aea7ed7a2ecdc33e044c0f7a5e6f47a63d738c6292',
  },
  'ts/coverage-fixture-bad': {
    version: 1,
    sha256: 'df3b6dc8251e6fbbb9e39122c9cd4dd92056a7f8fb059d9a29c1517f3bf3c82c',
  },
  'ts/coverage-fixture-bad-test': {
    version: 1,
    sha256: '3b8ffd5a6c2bbf68f2570336148548c3c9248af282a0456740172856c28bcd43',
  },
  'ts/coverage-fixture-config-good': {
    version: 4,
    sha256: '1f3ee5ccb3821259a5f459fc870c3609783369c142977b7260fc44c0b9555578',
  },
  'ts/coverage-fixture-config-bad': {
    version: 4,
    sha256: 'b2e55ae274ee0d3d4639c1a355fd35a64e3f46941bee521ac8adfbbff83889f4',
  },
  'ts/pre-commit': {
    version: 4,
    sha256: 'e1255421650a5be484a19d5213b804ad1e2cf5831b78aa5f94777b8dd429e5b0',
  },
  'ts/pre-push': {
    version: 5,
    sha256: '42c86eaeb256356ca2723535d1e1585c5e2684e5c4f3a67fe3acba843529853f',
  },
  'ts/ci': {
    version: 7,
    sha256: 'c5c2ed8454cae887610b667fbf9920b0203e97dbb3055f6562c434e7d03308b8',
  },
};

const YARN_BUN_CONTEXT_NAMES = ['yarn-enforce', 'yarn1-enforce', 'bun-enforce'] as const;

const YARN_BUN_TEMPLATE_PINS: Record<string, { version: number; sha256: string }> = {
  'ts/ratchet-wrapper': {
    version: 3,
    sha256: '3eedcf56a64e276d3a8e5dd96ac6da8909bde07e6b4263590cd2b9dfb8eb53f3',
  },
  'ts/architecture-config': {
    version: 1,
    sha256: 'bdc7a8d0e9edb39026efc0e2c44c904dfde33a632d844db844dc8d8997b868b7',
  },
  'ts/architecture': {
    version: 1,
    sha256: '430d8677c64a250899137b338f70aad28e9d3a97d4b91aef6e35e08939e8c7cf',
  },
  'ts/architecture-fixture-config': {
    version: 1,
    sha256: 'e22e7b1635e18ee07b9f145b0b652788489e77caacd48631cfb51444abe2f130',
  },
  'ts/architecture-good-core': {
    version: 1,
    sha256: '9eb7df0fa16d9fcf455c9a3c3c9489aa150b2dd85fa0180145e37d756b405412',
  },
  'ts/architecture-good-app': {
    version: 1,
    sha256: '3bd34b66be9b6f1a2917f833107fcb34ce79d367da8d35ec3e238dd0846181e3',
  },
  'ts/architecture-bad-core': {
    version: 1,
    sha256: 'e5d4928b1f300cadf21918005762475c1def5abd230bc757b707ce7403d24250',
  },
  'ts/architecture-bad-app': {
    version: 1,
    sha256: '08cc074788f24b092a6cefc54bb89fc3027ad195c81e0c7fd5127d7d325e0911',
  },
  'ts/no-explicit-any-config': {
    version: 1,
    sha256: '88c3a8f5088de1ea5e84542bbf6448ae07b311f1e49ddd6316d3b6a88a05c9df',
  },
  'ts/no-explicit-any-good': {
    version: 1,
    sha256: '5ba4cb92327c73bfbfcdd3a44493cefdd8b8a87e756d5c3a1ec5095f773ec756',
  },
  'ts/no-explicit-any-bad': {
    version: 1,
    sha256: '0cb790b8efcebcf632619018a9e4f6f1fd4a51b987600693785dfc113df9a1ed',
  },
  'repo/check-sprint-evidence': {
    version: 1,
    sha256: '513c3d296d18f76814297e0c7ab09476c5a7b83719526be2059446f87eed06ee',
  },
  'repo/sprint-readme': {
    version: 1,
    sha256: '513c13f5bdeacdbfb5faf1d64d883a94c52d809f10cc4d9581a79cfaba32b8b5',
  },
  'repo/sprint-example-contract': {
    version: 1,
    sha256: 'cc88d4a17ccc0f255deb63026698c0ad7c96d33bd79568d034dcc19da00437cb',
  },
  'repo/sprint-example-evaluation': {
    version: 1,
    sha256: 'e8db3525bfe8e1f5dc01217366d2091ef62f6830c9b7a4862b61a1c0183981a8',
  },
  'repo/sprint-fixture-good-contract': {
    version: 1,
    sha256: 'f2e81beed50ef5f5b0949274c82a45e5acc8e44c3561eb9ced230bfc08fec21b',
  },
  'repo/sprint-fixture-good-evaluation': {
    version: 1,
    sha256: 'd6f4461c9149dbe14cf0088ec75a6ea01ba27e1a6f51c3a25fd08d1d168b7882',
  },
  'repo/sprint-fixture-bad-contract': {
    version: 1,
    sha256: 'e713f03fc3919fc2a7889284e9781a479bbd3a3415133f208cae0e3926fceaab',
  },
  'repo/sprint-fixture-bad-evaluation': {
    version: 1,
    sha256: '8570384e49e8499a8b1c187f15eb2bed91c909fa27931dfb26ba9c565cbecead',
  },
  'repo/agents-md': {
    version: 1,
    sha256: '5f786b085d4ac5f96177df3fb871da16d1f026f70d46625597a977cfbb034aa0',
  },
  'ts/playwright-harness-config': {
    version: 1,
    sha256: '5c316a5d6f43fca14956663c80eadbdd9fd7d3cdb0eedf3e38345758b12aeeae',
  },
  'ts/playwright-example-spec': {
    version: 1,
    sha256: 'e6bae52aab8265469dee023b044b120a82d2b807fc7983de51bcb807a8f7bc5e',
  },
  'ts/playwright-fixture-config': {
    version: 1,
    sha256: 'e684a4cf44b89eb568df57a38b1eb7ee46a757822c0d1d75f18996f8436ca623',
  },
  'ts/playwright-fixture-server': {
    version: 1,
    sha256: '0db5204a71b48b6f11cd4382423ac37da5d050d8c73748754bebe01de3cdb325',
  },
  'ts/playwright-fixture-good': {
    version: 1,
    sha256: '24611a1fc461adaa813e07978ae6c78e8b326e0dd582671599e15defae3678a4',
  },
  'ts/playwright-fixture-bad': {
    version: 1,
    sha256: 'c095122468723251001b1d9db2c4127d5a769e1f35b038b3edcd1a473e9dde15',
  },
  'repo/pr-template': {
    version: 1,
    sha256: '9226a131fe5e14ae33e9abc7cd268c59e256ecd244702a1e7b0573c22568f6d7',
  },
  'repo/pr-ai-declaration': {
    version: 1,
    sha256: '0d38e50daf82a61e0a50fcf2fee1cb78dcd15e00f25fa2908ffee1e8488f00aa',
  },
  'repo/issue-template-bug': {
    version: 1,
    sha256: 'c3c2af3d6740c962983e4c17e4ab23ce8a7ee0ba7d537aa323c22b3357ac35c3',
  },
  'repo/issue-template-feature': {
    version: 1,
    sha256: 'b498b02c7a9cda7427aaaa2d925667a3091e1adf771c221716b1eea655077757',
  },
  'repo/issue-template-config': {
    version: 1,
    sha256: 'b9141258fdb29b752e9c0ed56cf16f70535de240ff03a417c38c230a46fd78ee',
  },
  'repo/dependabot': {
    version: 1,
    sha256: '3be0f41e1cf10d49bb75c0b85a73117462643f5598ab6e37a4d7e0f25cf6cd81',
  },
  'repo/github-agents-md': {
    version: 1,
    sha256: 'eb061eb3d944d3f00612fda74e9852ad63a666e27f38a7e1bccf4b0db943c48f',
  },
  'repo/check-agents-md': {
    version: 1,
    sha256: 'b4ef81c4b788e418d93ef81cd0430f35006161a1e86a55889a9c5e0f0bd6cf24',
  },
  'repo/agents-md-good': {
    version: 1,
    sha256: 'acf358e14df2a8dfccbb8ace30d2b6a282b42c8f7d32ff1208440c3866e7afe7',
  },
  'repo/agents-md-bad': {
    version: 1,
    sha256: '80b7ae43b241348af9508f9e00df7b13e9ed2dcac0ad4f2c4fb599f37baeb437',
  },
  'ts/oxlint': {
    version: 2,
    sha256: '5a9a7ff5af607667b20447ed73684b64bb3e376d7201ed69399ce1c7083a2405',
  },
  'ts/prettier': {
    version: 1,
    sha256: '95371e5976a364e06f06a35283706e10bee0c76660e403f5c2beda66a263ea12',
  },
  'ts/prettier-ignore': {
    version: 3,
    sha256: 'c67ecdc405b1242fc8c6849bc2f6d39207f74cf937167b84c111d8395e80347f',
  },
  'ts/tsconfig': {
    version: 1,
    sha256: '5956c0773098680ac48d5feda54cd25481df1c7e828f5bc0cb9b305a1644d293',
  },
  'ts/vitest': {
    version: 1,
    sha256: '591f209fc57327db7b824768900c41505c3cfab9fb99008377ac2f5ba5a0c947',
  },
  'ts/no-empty-catch': {
    version: 1,
    sha256: '0615a822b18fd8d005c5a03ba573bd9025b1be7b32e3a6a1a664d8f68973addf',
  },
  'ts/no-empty-catch-good': {
    version: 1,
    sha256: '81d34626fffefc9a25de501785f1c2e25aeb955c5a0f8a167dc8f73912421f42',
  },
  'ts/no-empty-catch-bad': {
    version: 1,
    sha256: 'ace202ff7d054d42445a284776f41db20fcb84079e7f7b9526cb7d68d7512936',
  },
  'ts/no-unknown-cast': {
    version: 2,
    sha256: 'd959706608f695d7da1c6337d028d0b63cb65efa3fc23fac3add06840466b53f',
  },
  'ts/no-unknown-cast-good': {
    version: 2,
    sha256: 'd6b54ccbe5cc14edc1c95680aba073cc25767dceefe4324deed4bb4eec54079d',
  },
  'ts/no-unknown-cast-bad': {
    version: 2,
    sha256: 'd2852254b9d79b89286074b7012a9fab4479d138eb45f5b4feecf1aa9228e406',
  },
  'ts/lint-fixture-good': {
    version: 1,
    sha256: 'aec8c062bcd2f921c09208ae15664f3b304ac644ff67c7f8475228ab1c064fed',
  },
  'ts/lint-fixture-bad': {
    version: 1,
    sha256: '7ba87c902237fdbf5159a70fde27e80ea29ef939366f037c886cc0a01f4b4d38',
  },
  'ts/format-fixture-good': {
    version: 1,
    sha256: 'cc4df1b4d5ed6ce2e65328a2fc601363335696806d82910584e71f0a282c96aa',
  },
  'ts/format-fixture-bad': {
    version: 1,
    sha256: 'b902c8522e1f64b6bd6041e1838e62d6348181adb38b2b589a9b292e4c6cc408',
  },
  'ts/format-fixture-ignore': {
    version: 1,
    sha256: '1dcffebdd1ed280bb56fe2287cb22e2acdb5f0aa8b11dcb4537d7a778e7eac87',
  },
  'ts/typecheck-fixture-good': {
    version: 1,
    sha256: '612ea38f0bd9f3afb58344babf15d5e4849d0632041d94a1955c0cf95d5436ac',
  },
  'ts/typecheck-fixture-bad': {
    version: 1,
    sha256: '36885449114880ec95b7b8eac64aa08a7cb1a01f4ca27db9c7de4d973da478c9',
  },
  'ts/typecheck-fixture-config-good': {
    version: 1,
    sha256: 'a202d950182a6a20e15b9c47257d4b6d4cccbc2df704a59df4d084a4ef486e88',
  },
  'ts/typecheck-fixture-config-bad': {
    version: 1,
    sha256: '655d41c39b0caa4c88c989a5ea5b78ea416b74552be6dd9bb4fb160615dc5961',
  },
  'ts/test-fixture-good': {
    version: 1,
    sha256: '6b0561b0ae8366369585b39d3b021452235e5e70bd93c4dc7fb467d080ac7b76',
  },
  'ts/test-fixture-bad': {
    version: 1,
    sha256: '2520b22449b967057daa3827f1fbb28c3cace2ddacad6f100f0efc887d54c0ff',
  },
  'ts/test-fixture-config-good': {
    version: 3,
    sha256: '36c126bdbf9702434f8a3fb23cfb8075aa65c5bec9ba471d0856d049db776fc2',
  },
  'ts/test-fixture-config-bad': {
    version: 3,
    sha256: 'fc3c9939f2a3231d901429eeecf135d2ddb0d5e549847d1afc606ee99c0e6ed6',
  },
  'ts/coverage-fixture-good': {
    version: 1,
    sha256: '50c4adb837a8b2537320feca5f6c50b68db12b9ba8486fbd4805c1201b2cda7f',
  },
  'ts/coverage-fixture-good-test': {
    version: 1,
    sha256: 'b980a3550d0cd3ea292d7d86c59437905d6ac15dfcb18c14aac017c1a5f86da0',
  },
  'ts/coverage-fixture-bad': {
    version: 1,
    sha256: '46834f9d09a21ca9cdd5464aba575d145acfc6aa1670b94ef60765c06bb81987',
  },
  'ts/coverage-fixture-bad-test': {
    version: 1,
    sha256: '57b2025a485c6f866543dff85454c5c3febbfd33c539a8514525567f589bd02a',
  },
  'ts/coverage-fixture-config-good': {
    version: 4,
    sha256: '0a57b820eab657a44abe78f98cff63adb167fa2041d7bcaa4e99914df1f4b016',
  },
  'ts/coverage-fixture-config-bad': {
    version: 4,
    sha256: '347f05375100cc9a5808ba5051d0a83f1f25b27aad2dcb1d9bdf512ff041d61b',
  },
  'ts/pre-commit': {
    version: 4,
    sha256: '0833114627e08ae76a70d53749bc01435d8b3066279652eaa0cf84d7553d0016',
  },
  'ts/pre-push': {
    version: 5,
    sha256: 'eb4e9f83e8155cceb7ecf6f951944981c401c9f7d20bda7dbe97fa990200abfa',
  },
  'ts/ci': {
    version: 7,
    sha256: 'a2ddf0f12b2ead3267f013bd81af78e2fc444c912dab5893dc172b7ebad5914c',
  },
};

function makeFacts(packageManager: PackageManagerName): ProjectFacts {
  return {
    root: '/virtual/dogfood',
    name: 'dogfood',
    stack: 'typescript-node',
    packageManager,
    hasPackageJson: true,
    hasTsconfig: true,
    hasGit: true,
    existingFiles: [],
    ciFiles: [],
  };
}

interface ContextSpec {
  packageManager: PackageManagerName;
  projectName: string;
  selection: SelectionOptions;
  packageManagerSpec?: string;
  baselinePath?: string;
}

function renderContexts(specs: ContextSpec[]): RenderContext[] {
  const contexts: RenderContext[] = [];
  for (const spec of specs) {
    const plan = typescriptAdapter.buildPlan(makeFacts(spec.packageManager), spec.selection);
    contexts.push({
      projectName: spec.projectName,
      packageManager: spec.packageManager,
      ...(spec.packageManagerSpec === undefined
        ? {}
        : { packageManagerSpec: spec.packageManagerSpec }),
      constraints: plan.constraints.map(manifestConstraint),
      ...(spec.baselinePath === undefined ? {} : { baselinePath: spec.baselinePath }),
    });
  }
  return contexts;
}

function buildRepresentativeCases(): {
  contexts: RenderContext[];
  yarnBunContexts: RenderContext[];
  seededTemplateIds: Set<string>;
} {
  const allIds = typescriptAdapter
    .catalogConstraints(makeFacts('pnpm'))
    .map((constraint) => constraint.id);
  const specs: ContextSpec[] = [
    {
      packageManager: 'pnpm',
      projectName: 'dogfood',
      selection: { constraints: allIds },
    },
    {
      packageManager: 'npm',
      projectName: 'dogfood-app',
      selection: { constraints: allIds, report: ['ts/lint', 'ts/format'] },
      packageManagerSpec: 'npm@10.0.0',
    },
    {
      packageManager: 'pnpm',
      projectName: 'dogfood',
      selection: { constraints: allIds, ratchet: ['ts/lint', 'ts/typecheck'] },
      packageManagerSpec: 'pnpm@9.12.3',
      baselinePath: '.harness/ratchet-baseline.json',
    },
  ];
  const yarnBunSpecs: ContextSpec[] = [
    {
      packageManager: 'yarn',
      projectName: 'dogfood-yarn',
      selection: { constraints: allIds },
      packageManagerSpec: 'yarn@4.19.0',
    },
    {
      packageManager: 'yarn',
      projectName: 'dogfood-yarn1',
      selection: { constraints: allIds },
      packageManagerSpec: 'yarn@1.22.22',
    },
    {
      packageManager: 'bun',
      projectName: 'dogfood-bun',
      selection: { constraints: allIds },
      packageManagerSpec: 'bun@1.5.0',
    },
  ];

  const contexts = renderContexts(specs);
  const yarnBunContexts = renderContexts(yarnBunSpecs);
  const ownershipByTemplate = new Map<string, Set<string>>();
  for (const spec of [...specs, ...yarnBunSpecs]) {
    const plan = typescriptAdapter.buildPlan(makeFacts(spec.packageManager), spec.selection);
    for (const file of plan.files) {
      const set = ownershipByTemplate.get(file.templateId) ?? new Set<string>();
      set.add(file.ownership);
      ownershipByTemplate.set(file.templateId, set);
    }
  }

  const seededTemplateIds = new Set<string>();
  for (const [templateId, owners] of ownershipByTemplate) {
    if ([...owners].every((owner) => owner === 'seeded')) seededTemplateIds.add(templateId);
  }
  assert.equal(contexts.length, CONTEXT_NAMES.length);
  assert.equal(yarnBunContexts.length, YARN_BUN_CONTEXT_NAMES.length);
  assert.ok(seededTemplateIds.size > 0);
  return { contexts, yarnBunContexts, seededTemplateIds };
}

function combinedRenderHash(template: TemplateDefinition, contexts: RenderContext[]): string {
  const joined = contexts
    .map(
      (context) => `${context.packageManager}:${context.projectName}\n${template.render(context)}`,
    )
    .join('\n---\n');
  return sha256(joined);
}

function assertPinGroup(
  groupName: string,
  pins: Record<string, { version: number; sha256: string }>,
  contexts: RenderContext[],
  seededTemplateIds: Set<string>,
): void {
  const templates = typescriptAdapter.templates;
  assert.deepEqual(Object.keys(pins).sort(), templates.map((t) => t.id).sort());

  for (const template of templates) {
    const pin = pins[template.id];
    assert.ok(pin, `missing ${groupName} entry for ${template.id}`);
    assert.ok(
      template.version >= pin.version,
      `${template.id}: version decreased from ${pin.version} to ${template.version}`,
    );
    const hash = combinedRenderHash(template, contexts);
    if (!seededTemplateIds.has(template.id) && hash !== pin.sha256) {
      assert.ok(
        template.version > pin.version,
        `${template.id} (${groupName}): rendered output changed without bumping template.version (${pin.version}); bump version in templates.ts and update pins, then document in docs/upgrade.md`,
      );
    }
    assert.equal(
      hash,
      pin.sha256,
      `${template.id} (${groupName}): rendered output differs from pin; if intentional, bump version when required and update pins`,
    );
  }
}

test('template render pins catch output changes without a version bump', () => {
  const { contexts, yarnBunContexts, seededTemplateIds } = buildRepresentativeCases();
  assertPinGroup('TEMPLATE_PINS', TEMPLATE_PINS, contexts, seededTemplateIds);
  assertPinGroup(
    'YARN_BUN_TEMPLATE_PINS',
    YARN_BUN_TEMPLATE_PINS,
    yarnBunContexts,
    seededTemplateIds,
  );
});

test('assertPinGroup rejects unbumped non-seeded changes and missing keys', () => {
  const { contexts, yarnBunContexts, seededTemplateIds } = buildRepresentativeCases();
  const staleCi = {
    ...TEMPLATE_PINS,
    'ts/ci': { version: TEMPLATE_PINS['ts/ci']!.version, sha256: '0'.repeat(64) },
  };
  assert.throws(
    () => assertPinGroup('test', staleCi, contexts, seededTemplateIds),
    /without bumping template\.version/,
  );
  const staleYarnCi = {
    ...YARN_BUN_TEMPLATE_PINS,
    'ts/ci': { version: YARN_BUN_TEMPLATE_PINS['ts/ci']!.version, sha256: '0'.repeat(64) },
  };
  assert.throws(
    () => assertPinGroup('test-yarn', staleYarnCi, yarnBunContexts, seededTemplateIds),
    /without bumping template\.version/,
  );
  const missing = { ...TEMPLATE_PINS };
  delete missing['ts/oxlint'];
  assert.throws(() => assertPinGroup('test', missing, contexts, seededTemplateIds));
});

const WHITESPACE_SCRIPT = join(PROJECT_ROOT, 'scripts', 'check-whitespace.mjs');

function runWhitespaceInTempDir(t: test.TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'harness-kit-ws-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  const result = spawnSync(process.execPath, [WHITESPACE_SCRIPT], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}

test('check-whitespace.mjs accepts clean files and catches real defects', async (t) => {
  await t.test('clean repository passes with exit 0', () => {
    const result = runWhitespaceInTempDir(t, {
      'AGENTS.md': '# Project\n',
      'skills/harness-kit/SKILL.md': '# Skill\n',
      'src/ok.ts': 'export const value = 1;\n',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });

  const negatives: Array<{
    name: string;
    files: Record<string, string>;
    diagnostic: string;
  }> = [
    {
      name: 'trailing whitespace',
      files: { 'src/a.ts': 'const x = 1;  \n' },
      diagnostic: 'src/a.ts:1: trailing whitespace',
    },
    {
      name: 'CRLF line endings',
      files: { 'README.md': '# Title\r\n' },
      diagnostic: 'README.md: contains CR/CRLF line endings; use LF',
    },
    {
      name: 'missing final newline',
      files: { 'package.json': '{"name":"demo"}' },
      diagnostic: 'package.json: missing final newline',
    },
    {
      name: 'AGENTS.md line budget',
      files: { 'AGENTS.md': `${'line\n'.repeat(151)}` },
      diagnostic: 'AGENTS.md: exceeds 150-line budget (151 lines)',
    },
    {
      name: 'SKILL.md line budget',
      files: { 'skills/harness-kit/SKILL.md': `${'line\n'.repeat(151)}` },
      diagnostic: 'skills/harness-kit/SKILL.md: exceeds 150-line budget (151 lines)',
    },
  ];

  for (const item of negatives) {
    await t.test(`rejects ${item.name}`, () => {
      const result = runWhitespaceInTempDir(t, item.files);
      assert.equal(result.status, 1, `expected exit 1, stderr: ${result.stderr}`);
      assert.ok(
        result.stderr.includes(item.diagnostic),
        `expected stderr to include ${JSON.stringify(item.diagnostic)}, got:\n${result.stderr}`,
      );
    });
  }
});

const ALLOWED_FS_IMPORTS = new Set([
  'existsSync',
  'readFileSync',
  'statSync',
  'lstatSync',
  'readdirSync',
  'realpathSync',
  'readlinkSync',
  'accessSync',
]);
const DIRECT_WRITE_CALL =
  /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|mkdirSync|rmSync|unlinkSync|renameSync|copyFileSync|chmodSync|cpSync)\s*\(/;

const DYNAMIC_FS_IMPORT = /\bimport\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]/;

function findLayeringViolation(name: string, text: string): string | null {
  for (const match of text.matchAll(/\bimport\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
    const clause = (match[1] ?? '').trim();
    const specifier = match[2] ?? '';
    if (specifier === 'node:fs/promises' || specifier === 'fs/promises') {
      return `${name}: import from ${specifier} is forbidden in src/app (use applyChangeSet)`;
    }
    if (specifier !== 'node:fs' && specifier !== 'fs') continue;

    if (!(clause.startsWith('{') && clause.endsWith('}'))) {
      return `${name}: only named read-only imports from node:fs are allowed, got ${clause}`;
    }
    for (const part of clause.slice(1, -1).split(',')) {
      const trimmed = part.trim();
      if (trimmed === '' || trimmed.startsWith('type ')) continue;
      const importedName = trimmed.split(/\s+as\s+/)[0]?.trim() ?? '';
      if (!ALLOWED_FS_IMPORTS.has(importedName)) {
        return `${name}: fs import ${importedName} is not in the read-only allowlist (mutate files via applyChangeSet)`;
      }
    }
  }

  if (DYNAMIC_FS_IMPORT.test(text)) {
    return `${name}: dynamic fs import is forbidden in src/app (use applyChangeSet)`;
  }

  const callMatch = DIRECT_WRITE_CALL.exec(text);
  if (callMatch !== null) {
    return `${name}: direct write call ${callMatch[0]} is forbidden in src/app (build a ChangeSet and call applyChangeSet)`;
  }
  return null;
}

test('src/app never imports or calls direct filesystem write APIs', () => {
  const appDir = join(PROJECT_ROOT, 'src', 'app');
  const files = readdirSync(appDir)
    .filter((name) => name.endsWith('.ts'))
    .sort();
  assert.ok(files.length > 0);

  for (const name of files) {
    const text = readFileSync(join(appDir, name), 'utf8');
    const violation = findLayeringViolation(name, text);
    assert.equal(violation, null, violation ?? undefined);
  }
});

test('src/app layering guard accepts type-only imports and rejects fs bypasses', () => {
  const allowed = [
    "import type { Stats } from 'node:fs';",
    "import type * as fs from 'node:fs';",
    "import { type Dirent, readdirSync } from 'node:fs';",
    "import { readFileSync as read } from 'fs';",
    "import { applyChangeSet } from '../core/change-set.ts';",
  ];
  for (const text of allowed) {
    assert.equal(findLayeringViolation('sample.ts', text), null, text);
  }

  const forbidden = [
    "import { writeFileSync } from 'node:fs';",
    "import fs from 'node:fs';",
    "import * as fs from 'node:fs';",
    "import { readFileSync } from 'node:fs/promises';",
    "import { readdirSync } from 'fs/promises';",
    "await import('node:fs/promises')",
    "const fs = await import('node:fs')",
    "import('fs')",
    "writeFileSync('a.txt', 'x')",
  ];
  for (const text of forbidden) {
    assert.notEqual(findLayeringViolation('sample.ts', text), null, text);
  }
});
