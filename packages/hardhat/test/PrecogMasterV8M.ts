import {expect} from "chai";
import {ethers} from "hardhat";
import {PrecogToken, PrecogMasterV8M, PrecogMarketV8, FakeDai, FakeUSDC} from "../typechain-types";
import {HardhatEthersSigner} from "@nomicfoundation/hardhat-ethers/signers";
import {LSLMSR} from "../libs/markets";
import {PERMIT2_ADDRESS, PERMIT2_BYTECODE} from "../libs/permit2"
import {BEBE_ABI, BEBE_BYTECODE} from "../libs/bebe"
import {fromInt128toNumber, fromNumberToInt128, getCurrentBlockTimestamp} from "../libs/helpers"

describe("Precog Master V8M", function () {
    const detailsEnabled: boolean = process.env.TEST_DETAILS === 'true';
    let pre: PrecogToken;
    let market: PrecogMarketV8;
    let master: PrecogMasterV8M;
    let admin: HardhatEthersSigner;
    let user: HardhatEthersSigner;
    let caller: HardhatEthersSigner;
    let marketOperator: HardhatEthersSigner;
    let dai: FakeDai;
    let usdc: FakeUSDC;
    let localMarket: LSLMSR;

    beforeEach(async function () {
        [admin, user, caller, marketOperator] = await ethers.getSigners();
    })

    describe("Deployment & setup", function () {
        it("Deploy PrecogMasterV8M contract", async function () {
            const PrecogMaster = await ethers.getContractFactory("PrecogMasterV8M");
            const initialAdmin = admin.address;
            master = await PrecogMaster.deploy(initialAdmin);

            // Verify master initialization
            const ADMIN_ROLE = await master.ADMIN_ROLE();
            const isAdmin = await master.hasRole(ADMIN_ROLE, initialAdmin);
            expect(isAdmin).to.be.true;
        })

        it("Deploy and Mint a test Token for users", async function () {
            const PRE = await ethers.getContractFactory("PrecogToken");
            const precogOwner = admin.address;
            pre = await PRE.deploy(precogOwner);

            const initialSupply = ethers.parseUnits("2000", 18);
            await pre.mint(admin.address, initialSupply);
            await pre.mint(marketOperator.address, initialSupply * BigInt(3));
            await pre.mint(caller.address, ethers.parseEther("1"));
            await pre.mint(user.address, initialSupply);

            // Verify token balances
            expect(await pre.balanceOf(admin.address)).to.equal(initialSupply);
            expect(await pre.balanceOf(marketOperator.address)).to.equal(initialSupply * BigInt(3));
            expect(await pre.balanceOf(caller.address)).to.equal(ethers.parseEther("1"));
            expect(await pre.balanceOf(user.address)).to.equal(initialSupply);
        })

        it("Deploy Base PrecogMarket contract", async function () {
            const collateralAddress = await pre.getAddress();
            const PrecogMarket = await ethers.getContractFactory("PrecogMarketV8");
            market = await PrecogMarket.deploy();
            await market.initialize(collateralAddress);

            // Verify market initialization
            const marketCollateral = await market.token();
            const marketOwner = await market.owner();
            expect(marketCollateral).to.equal(collateralAddress);
            expect(marketOwner).to.equal(admin.address);
        })

        it("The base PrecogMarket returns empty info before setup", async function () {
            // The base market is initialized but never set up: a real contract-level state
            // A market registered by the master can't be empty (clone + setup happen atomically)
            const info: any[] = await market.getMarketInfo();
            expect(info[0]).to.equal(0n);
            expect(info[1].length).to.equal(0);
            expect(info[2]).to.equal(0n);
            expect(info[3]).to.equal(0n);
            expect(info[4]).to.equal(0n);
            expect(info[5]).to.equal(0n);
        })

        it("Deploy Permit2 contract (only if needed)", async function () {
            let permit2Code = await ethers.provider.getCode(PERMIT2_ADDRESS);

            // Check if are executing on a local chain or a fork (deploy only if needed)
            if (permit2Code == '0x') {
                // Set Permit2 deployed bytecode into official deployed address
                await ethers.provider.send("hardhat_setCode", [PERMIT2_ADDRESS, PERMIT2_BYTECODE]);

                // Get code of selected address
                permit2Code = await ethers.provider.getCode(PERMIT2_ADDRESS);
            }

            // Compare against expected mainnet code
            expect(permit2Code.length).to.equal(PERMIT2_BYTECODE.length)

            // The master exposes the canonical Permit2 address
            expect(await master.PERMIT2()).to.equal(PERMIT2_ADDRESS);
        })

        it("Set base market and config values on PrecogMaster", async function () {
            const marketAddress = await market.getAddress();
            const minOverround = 200;
            const minSellFeeFactor = 20;  // 5% Max Sell Fee (sellFee=1/sellFeeFactor)
            const protocolFee = 0;

            await master.setBaseMarket(marketAddress);
            await master.setMarketMinOverround(minOverround);
            await master.setMarketMinSellFeeFactor(minSellFeeFactor);
            await master.setProtocolFeeFactor(protocolFee);

            // Verify market initial configs
            const marketConfigs = await master.getMarketsConfigs();
            expect(marketConfigs[0]).to.equal(marketAddress);
            expect(marketConfigs[1]).to.equal(minOverround);
            expect(marketConfigs[2]).to.equal(minSellFeeFactor);
            expect(marketConfigs[3]).to.equal(protocolFee);
        })

        it("Add 'ADMIN' account to PrecogMaster access list", async function () {
            await master.addAdmin(admin.address);

            // Verify role on PrecogMaster
            const ADMIN_ROLE = await master.ADMIN_ROLE();
            const isAdmin = await master.hasRole(ADMIN_ROLE, admin.address);
            expect(isAdmin).to.be.true;
        })

        it("Add 'CALLER' account to PrecogMaster access list", async function () {
            await master.addCaller(caller.address);

            // Verify role on PrecogMaster
            const CALLER_ROLE = await master.CALLER_ROLE();
            const isCaller = await master.hasRole(CALLER_ROLE, caller.address);
            expect(isCaller).to.be.true;
        })

        it("Add 'MARKET_OPERATOR' account to PrecogMaster access list", async function () {
            await master.addMarketOperator(marketOperator.address);

            // Verify role on PrecogMaster
            const MARKET_OPERATOR_ROLE = await master.MARKET_OPERATOR_ROLE();
            const isMarketOperator = await master.hasRole(MARKET_OPERATOR_ROLE, marketOperator.address);
            expect(isMarketOperator).to.be.true;
        })

        it("Transfer ownership of test Token to PrecogMaster", async function () {
            const masterAddress = await master.getAddress();
            await pre.transferOwnership(masterAddress);

            // Verify ownership
            const preOwner = await pre.owner();
            expect(preOwner).to.equal(masterAddress);
        })

        it("Add test Token as ownedCollateral on PrecogMaster", async function () {
            const collateralAddress = await pre.getAddress();

            await master.addOwnedCollateral(collateralAddress);  // Test add function [should not revert]
            await master.removeOwnedCollateral(collateralAddress);  // Test remove function [should not revert]

            // Add test token as owned collateral for next tests
            await master.addOwnedCollateral(collateralAddress);

            // Verify whitelist inclusion
            const isOwnerCollateral = await master.ownedCollaterals(collateralAddress);
            expect(isOwnerCollateral).to.be.true;
        })

        it("Add valid oracle to PrecogMaster whitelist", async function () {
            const oracleAddress = admin.address;

            await master.addAllowedOracle(oracleAddress);  // Test add function [should not revert]
            await master.removeAllowedOracle(oracleAddress);  // Test remove function [should not revert]

            // Add oracle for next tests
            await master.addAllowedOracle(oracleAddress);

            // Verify whitelist inclusion
            const isOracleAllowed = await master.allowedOracles(oracleAddress);
            expect(isOracleAllowed).to.be.true;
        })

        it("Add valid receivers to PrecogMaster whitelist", async function () {
            const validReceiver = admin.address;

            await master.addAllowedReceiver(validReceiver);  // Test add function [should not revert]
            await master.removeAllowedReceiver(validReceiver);  // Test remove function [should not revert]

            // Add valid receiver for next tests
            await master.addAllowedReceiver(validReceiver);

            // Verify whitelist inclusion
            const isReceiverAllowed = await master.allowedReceivers(validReceiver);
            expect(isReceiverAllowed).to.be.true;
        })

        it("Deploy Fake DAI contract & send tokens to creator & user", async function () {
            const DAI = await ethers.getContractFactory("FakeDai");
            dai = await DAI.deploy(admin.address);
            await dai.mint(marketOperator.address, ethers.parseEther('2000'));
            await dai.mint(user.address, ethers.parseEther('100'));

            expect(await dai.balanceOf(marketOperator.address)).to.equal(ethers.parseEther('2000'));
            expect(await dai.balanceOf(user.address)).to.equal(ethers.parseEther('100'));
        })

        it("Deploy Fake USDC contract & send tokens to creator & user", async function () {
            const USDC = await ethers.getContractFactory("FakeUSDC");
            usdc = await USDC.deploy(admin.address);
            await usdc.mint(marketOperator.address, ethers.parseUnits('2000', 6));
            await usdc.mint(user.address, ethers.parseUnits('100', 6));

            expect(await usdc.balanceOf(marketOperator.address)).to.equal(ethers.parseUnits('2000', 6));
            expect(await usdc.balanceOf(user.address)).to.equal(ethers.parseUnits('100', 6));
        })

        it("Add valid collaterals to PrecogMaster whitelist", async function () {
            const preAddress = await pre.getAddress();
            const daiAddress = await dai.getAddress();
            const usdcAddress = await usdc.getAddress();

            await master.addAllowedCollateral(preAddress);  // Test add function [should not revert]
            await master.removeAllowedCollateral(preAddress);  // Test remove function [should not revert]

            // Add valid collaterals for next tests
            await master.addAllowedCollateral(preAddress);
            await master.addAllowedCollateral(daiAddress);
            await master.addAllowedCollateral(usdcAddress);

            // Verify whitelist inclusion
            const isPreAllowed = await master.allowedCollaterals(preAddress);
            const isDaiAllowed = await master.allowedCollaterals(daiAddress);
            const isUsdcAllowed = await master.allowedCollaterals(usdcAddress);
            expect(isPreAllowed).to.be.true;
            expect(isDaiAllowed).to.be.true;
            expect(isUsdcAllowed).to.be.true;
        })
    })

    describe("Access control functions", function () {
        const accessMarketId: number = 0;
        let masterAddress: string;
        let accessMarket: PrecogMarketV8;
        let accessMarketAddress: string;

        it("| Random accounts can't use 'onlyAdmin' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| User: ${user.address}`);
            }
            const call = master.connect(user).addAdmin(user);
            await expect(call).to.be.revertedWith("Only Admin");
        })

        it("| Random accounts can't use 'onlyCaller' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| User: ${user.address}`);
            }
            const call = master.connect(user).withdrawMarketCollateralTo(1, admin.address);
            await expect(call).to.be.revertedWith("Only Caller");
        })

        it("| Random accounts can't use 'onlyMarketOperator' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| User: ${user.address}`);
            }
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "", resolutionCriteria: "", imageURL: "", category: "", outcomes: "",
                creator: emptyAddress, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: emptyAddress,
            };
            const marketConfig = {
                oracle: emptyAddress, totalOutcomes: 0, liquidity: 0, overround: 0,
                sellFeeFactor: 100_000, collateralFunding: 0, collateralFunder: emptyAddress
            };
            const call: Promise<any> = master.connect(user).createMarket(marketData, marketConfig);
            await expect(call).to.be.revertedWith("Only Market Operator");
        })

        it("| Caller accounts can't use 'onlyAdmin' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| Caller: ${caller.address}`);
            }
            const call = master.connect(caller).addAdmin(user);
            await expect(call).to.be.revertedWith("Only Admin");
        })

        it("| Caller accounts can't use 'onlyMarketOperator' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| Caller: ${caller.address}`);
            }
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "", resolutionCriteria: "", imageURL: "", category: "", outcomes: "",
                creator: emptyAddress, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: emptyAddress,
            };
            const marketConfig = {
                oracle: emptyAddress, totalOutcomes: 0, liquidity: 0, overround: 0,
                sellFeeFactor: 100_000, collateralFunding: 0, collateralFunder: emptyAddress
            };

            const call: Promise<any> = master.connect(caller).createMarket(marketData, marketConfig);
            await expect(call).to.be.revertedWith("Only Market Operator");
        })

        it("| Caller accounts can't withdraw collateral to not allowed receiver", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| Caller: ${caller.address}`);
            }
            const marketId = 0;
            const invalidReceiver = user.address;
            const call: Promise<any> = master.connect(caller).withdrawMarketCollateralTo(marketId, invalidReceiver);
            await expect(call).to.be.revertedWith("Not allowed receiver");
        })

        it("| Market Operator accounts can't use 'onlyAdmin' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| MarketOperator: ${marketOperator.address}`);
            }
            const call = master.connect(marketOperator).addAdmin(user);
            await expect(call).to.be.revertedWith("Only Admin");
        })

        it("| Market Operator accounts can't use 'onlyCaller' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| MarketOperator: ${marketOperator.address}`);
            }
            const call = master.connect(marketOperator).withdrawMarketCollateralTo(1, admin.address);
            await expect(call).to.be.revertedWith("Only Caller");
        })

        it("| Admin accounts can't use 'onlyCaller' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| Admin: ${admin.address}`);
            }
            const call = master.connect(admin).withdrawMarketCollateralTo(1, admin.address);
            await expect(call).to.be.revertedWith("Only Caller");
        })

        it("| Admin accounts can't use 'onlyMarketOperator' functions", async function () {
            if (detailsEnabled) {
                console.log("");
                console.log(`\t| Admin: ${admin.address}`);
            }
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "", resolutionCriteria: "", imageURL: "", category: "", outcomes: "",
                creator: emptyAddress, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: emptyAddress,
            };
            const marketConfig = {
                oracle: emptyAddress, totalOutcomes: 0, liquidity: 0, overround: 0,
                sellFeeFactor: 100_000, collateralFunding: 0, collateralFunder: emptyAddress
            };

            const call: Promise<any> = master.connect(admin).createMarket(marketData, marketConfig);
            await expect(call).to.be.revertedWith("Only Market Operator");
        })

        it("| Deploy and setup a market for the access control tests", async function () {
            if (detailsEnabled) console.log("");
            // The shared master hosts the access control market and roles
            masterAddress = await master.getAddress();
            const preAddress = await pre.getAddress();

            await master.connect(admin).addAllowedOracle(marketOperator.address);
            await master.connect(admin).addAllowedReceiver(marketOperator.address);
            await pre.connect(marketOperator).approve(masterAddress, ethers.MaxUint256);

            const funding: bigint = ethers.parseEther("1000");
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Valid market", resolutionCriteria: "Valid criteria", imageURL: "", category: "",
                outcomes: "YES,NO", creator: marketOperator.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: preAddress,
            };
            const marketConfig = {
                oracle: marketOperator.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 100_000, collateralFunding: funding, collateralFunder: marketOperator.address,
            };
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            const marketInfo: any[] = await master.markets(accessMarketId);
            accessMarketAddress = marketInfo[7];
            accessMarket = await ethers.getContractAt("PrecogMarketV8", accessMarketAddress);

            if (detailsEnabled) {
                console.log(`\t| Master: ${masterAddress}`);
                console.log(`\t| Token: ${preAddress}`);
                console.log(`\t| Market: ${accessMarketAddress}`);
            }
            expect(Number(await master.createdMarkets())).be.equal(accessMarketId + 1);
            expect(accessMarketAddress).to.not.equal(emptyAddress);
        })

        it("| Role admins match the constructor setup", async function () {
            if (detailsEnabled) console.log("");

            const ADMIN_ROLE = await master.ADMIN_ROLE();
            const CALLER_ROLE = await master.CALLER_ROLE();
            const MARKET_OPERATOR_ROLE = await master.MARKET_OPERATOR_ROLE();
            const callerRoleAdmin = await master.getRoleAdmin(CALLER_ROLE);
            const operatorRoleAdmin = await master.getRoleAdmin(MARKET_OPERATOR_ROLE);

            if (detailsEnabled) {
                console.log(`\t| Master: ${await master.getAddress()}`);
                console.log(`\t| CALLER_ROLE managed by: ${callerRoleAdmin}`);
                console.log(`\t| MARKET_OPERATOR_ROLE managed by: ${operatorRoleAdmin}`);
            }

            // CALLER_ROLE is managed by ADMIN_ROLE (set on the constructor)
            expect(callerRoleAdmin).to.equal(ADMIN_ROLE);
            // MARKET_OPERATOR_ROLE is managed by ADMIN_ROLE (set on the constructor)
            expect(operatorRoleAdmin).to.equal(ADMIN_ROLE);
        })

        it("| Non-admin accounts can't grant or revoke roles", async function () {
            if (detailsEnabled) console.log("");
            const ADMIN_ROLE = await master.ADMIN_ROLE();

            if (detailsEnabled) {
                console.log(`\t| Master: ${await master.getAddress()}`);
                console.log(`\t| Random account without roles: ${user.address}`);
            }

            // A random account can't grant or revoke ADMIN_ROLE (its admin is DEFAULT_ADMIN_ROLE)
            const grantCall: Promise<any> = master.connect(user).grantRole(ADMIN_ROLE, user.address);
            await expect(grantCall).to.be.reverted;

            const revokeCall: Promise<any> = master.connect(user).revokeRole(ADMIN_ROLE, admin.address);
            await expect(revokeCall).to.be.reverted;
        })

        it("| Admin grants and revokes are idempotent (no duplicate events)", async function () {
            if (detailsEnabled) console.log("");
            const MARKET_OPERATOR_ROLE = await master.MARKET_OPERATOR_ROLE();

            if (detailsEnabled) {
                console.log(`\t| Master: ${await master.getAddress()}`);
                console.log(`\t| Granting and revoking MARKET_OPERATOR_ROLE on: ${user.address}`);
            }

            // Grant a new market operator from the default admin (emits RoleGranted)
            const grantCall: Promise<any> = master.connect(admin).grantRole(MARKET_OPERATOR_ROLE, user.address);
            await expect(grantCall).to.emit(master, "RoleGranted");
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, user.address)).to.be.true;

            // Re-granting an already granted role is a no-op (no event)
            const reGrant: Promise<any> = master.connect(admin).grantRole(MARKET_OPERATOR_ROLE, user.address);
            await expect(reGrant).to.not.emit(master, "RoleGranted");

            // Revoke it back (emits RoleRevoked)
            const revokeCall: Promise<any> = master.connect(admin).revokeRole(MARKET_OPERATOR_ROLE, user.address);
            await expect(revokeCall).to.emit(master, "RoleRevoked");
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, user.address)).to.be.false;

            // Re-revoking is a no-op (no event)
            const reRevoke: Promise<any> = master.connect(admin).revokeRole(MARKET_OPERATOR_ROLE, user.address);
            await expect(reRevoke).to.not.emit(master, "RoleRevoked");
        })

        it("| Accounts can only renounce roles for themselves", async function () {
            if (detailsEnabled) console.log("");
            const MARKET_OPERATOR_ROLE = await master.MARKET_OPERATOR_ROLE();

            if (detailsEnabled) {
                console.log(`\t| Master: ${await master.getAddress()}`);
                console.log(`\t| Operator renouncing for itself: ${user.address}`);
            }

            // Grant the market operator role to user to test the renounce flow
            await master.connect(admin).grantRole(MARKET_OPERATOR_ROLE, user.address);

            // A market operator can renounce its own role (emits RoleRevoked)
            const renounceCall: Promise<any> = master.connect(user).renounceRole(
                MARKET_OPERATOR_ROLE, user.address
            );
            await expect(renounceCall).to.emit(master, "RoleRevoked");
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, user.address)).to.be.false;

            // Renouncing for another account is not allowed
            const invalidRenounce: Promise<any> = master.connect(caller).renounceRole(
                MARKET_OPERATOR_ROLE, user.address
            );
            await expect(invalidRenounce).to.be.revertedWith("AccessControl: can only renounce roles for self");
        })

        it("| Only admin accounts can add and remove ADMIN, CALLER and MARKET_OPERATOR roles", async function () {
            if (detailsEnabled) console.log("");

            const ADMIN_ROLE = await master.ADMIN_ROLE();
            const CALLER_ROLE = await master.CALLER_ROLE();
            const MARKET_OPERATOR_ROLE = await master.MARKET_OPERATOR_ROLE();

            await master.connect(admin).addAdmin(user.address);
            await master.connect(admin).addCaller(user.address);
            await master.connect(admin).addMarketOperator(user.address);
            expect(await master.hasRole(ADMIN_ROLE, user.address)).to.be.true;
            expect(await master.hasRole(CALLER_ROLE, user.address)).to.be.true;
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, user.address)).to.be.true;

            await master.connect(admin).removeAdmin(user.address);
            await master.connect(admin).removeCaller(user.address);
            await master.connect(admin).removeMarketOperator(user.address);
            expect(await master.hasRole(ADMIN_ROLE, user.address)).to.be.false;
            expect(await master.hasRole(CALLER_ROLE, user.address)).to.be.false;
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, user.address)).to.be.false;
            // Non-admin accounts can't add or remove roles
            await expect(master.connect(user).addAdmin(user.address)).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).addCaller(caller.address)).to.be.revertedWith("Only Admin");

            const notAdminAddOperator: Promise<any> = master.connect(user).addMarketOperator(user.address);
            await expect(notAdminAddOperator).to.be.revertedWith("Only Admin");
            const notAdminRemoveOperator: Promise<any> = master.connect(user).removeMarketOperator(
                marketOperator.address
            );
            await expect(notAdminRemoveOperator).to.be.revertedWith("Only Admin");
            const notAdminRemoveAdmin: Promise<any> = master.connect(user).removeAdmin(admin.address);
            await expect(notAdminRemoveAdmin).to.be.revertedWith("Only Admin");
            const notAdminRemoveCaller: Promise<any> = master.connect(user).removeCaller(caller.address);
            await expect(notAdminRemoveCaller).to.be.revertedWith("Only Admin");
        })

        it("| A new admin can manage market operators and callers but not admins", async function () {
            if (detailsEnabled) console.log("");

            const ADMIN_ROLE = await master.ADMIN_ROLE();
            const CALLER_ROLE = await master.CALLER_ROLE();
            const MARKET_OPERATOR_ROLE = await master.MARKET_OPERATOR_ROLE();
            const newAccount = (await ethers.getSigners())[4];

            // The super admin grants ADMIN_ROLE to a new account
            await master.connect(admin).addAdmin(user.address);
            expect(await master.hasRole(ADMIN_ROLE, user.address)).to.be.true;

            // A regular admin can't add or remove other admins
            const addAdminCall: Promise<any> = master.connect(user).addAdmin(caller.address);
            await expect(addAdminCall).to.be.revertedWith("AccessControl: account is missing role");
            const removeAdminCall: Promise<any> = master.connect(user).removeAdmin(admin.address);
            await expect(removeAdminCall).to.be.revertedWith("AccessControl: account is missing role");

            // But it can onboard and remove a fresh market operator
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, newAccount.address)).to.be.false;
            await master.connect(user).addMarketOperator(newAccount.address);
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, newAccount.address)).to.be.true;
            await master.connect(user).removeMarketOperator(newAccount.address);
            expect(await master.hasRole(MARKET_OPERATOR_ROLE, newAccount.address)).to.be.false;

            // And a fresh caller
            expect(await master.hasRole(CALLER_ROLE, newAccount.address)).to.be.false;
            await master.connect(user).addCaller(newAccount.address);
            expect(await master.hasRole(CALLER_ROLE, newAccount.address)).to.be.true;
            await master.connect(user).removeCaller(newAccount.address);
            expect(await master.hasRole(CALLER_ROLE, newAccount.address)).to.be.false;

            // The super admin can still remove the new admin
            await master.connect(admin).removeAdmin(user.address);
            expect(await master.hasRole(ADMIN_ROLE, user.address)).to.be.false;
        })

        it("| Only caller accounts can withdraw collateral to whitelisted receivers", async function () {
            if (detailsEnabled) console.log("");

            await master.connect(admin).addAllowedReceiver(user.address);
            await accessMarket.connect(marketOperator).reportResult(accessMarketId, 1);

            const marketBalanceBefore: bigint = await pre.balanceOf(accessMarketAddress);
            const receiverBalanceBefore: bigint = await pre.balanceOf(user.address);
            await master.connect(caller).withdrawMarketCollateralTo(accessMarketId, user.address);

            expect(await pre.balanceOf(accessMarketAddress)).to.equal(0n);
            expect(await pre.balanceOf(user.address)).to.equal(receiverBalanceBefore + marketBalanceBefore);

            // Restore the global receiver whitelist
            await master.connect(admin).removeAllowedReceiver(user.address);
            // Non-caller accounts can't withdraw market collateral
            const notCallerWithdrawCall: Promise<any> = master.connect(user).withdrawMarketCollateralTo(
                accessMarketId, user.address
            );
            await expect(notCallerWithdrawCall).to.be.revertedWith("Only Caller");

        })
    })

    describe("Token utility functions", function () {
        it("| Only admin accounts can withdraw tokens held by the master", async function () {
            if (detailsEnabled) console.log("");
            const masterAddress: string = await master.getAddress();
            const preAddress: string = await pre.getAddress();

            // Mint tokens for the user through the master (token owner)
            await master.connect(admin).ownedTokenMint(preAddress, user.address, ethers.parseEther("2"));

            // Send tokens directly to the master (no market flow needed)
            const amount: bigint = ethers.parseEther("1");
            await pre.connect(user).transfer(masterAddress, amount);
            const masterTokens: bigint = await pre.balanceOf(masterAddress);

            if (detailsEnabled) {
                console.log(`\t| Master: ${masterAddress}, Token: ${preAddress}`);
                console.log(`\t| Tokens held by the master: ${ethers.formatEther(masterTokens)}`);
            }

            // The admin can withdraw them
            const adminBalanceBefore: bigint = await pre.balanceOf(admin.address);
            const withdrawCall: Promise<any> = master.connect(admin).withdraw(preAddress);
            await expect(withdrawCall).to.emit(pre, "Transfer").withArgs(masterAddress, admin.address, amount);
            expect(await pre.balanceOf(admin.address)).to.equal(adminBalanceBefore + amount);
            expect(await pre.balanceOf(masterAddress)).to.equal(0n);

            // Non-admin accounts can't withdraw the tokens held by the master
            await expect(master.connect(user).withdraw(preAddress)).to.be.revertedWith("Only Admin");
            // Withdrawing again with an empty balance transfers nothing
            const emptyWithdrawAmount: bigint = await master.connect(admin).withdraw.staticCall(preAddress);
            expect(emptyWithdrawAmount).to.equal(0n);
            const adminBalanceAfter: bigint = await pre.balanceOf(admin.address);
            await master.connect(admin).withdraw(preAddress);
            expect(await pre.balanceOf(admin.address)).to.equal(adminBalanceAfter);
        })

        it("| Only admin accounts can mint, move and burn owned token", async function () {
            if (detailsEnabled) console.log("");
            const preAddress: string = await pre.getAddress();

            const userBalanceBefore: bigint = await pre.balanceOf(user.address);
            const callerBalanceBefore: bigint = await pre.balanceOf(caller.address);

            await master.connect(admin).ownedTokenMint(preAddress, user.address, ethers.parseEther("100"));
            expect(await pre.balanceOf(user.address)).to.equal(userBalanceBefore + ethers.parseEther("100"));

            await master.connect(admin).ownedTokenMove(
                preAddress, user.address, caller.address, ethers.parseEther("20")
            );
            expect(await pre.balanceOf(user.address)).to.equal(userBalanceBefore + ethers.parseEther("80"));
            expect(await pre.balanceOf(caller.address)).to.equal(callerBalanceBefore + ethers.parseEther("20"));

            await master.connect(admin).ownedTokenBurn(preAddress, user.address, ethers.parseEther("40"));
            expect(await pre.balanceOf(user.address)).to.equal(userBalanceBefore + ethers.parseEther("40"));
            // Non-admin accounts can't mint, move or burn owned tokens
            const notAdminMintCall: Promise<any> = master.connect(user).ownedTokenMint(
                preAddress, user.address, 1n
            );
            await expect(notAdminMintCall).to.be.revertedWith("Only Admin");
            const notAdminBurnCall: Promise<any> = master.connect(user).ownedTokenBurn(
                preAddress, user.address, 1n
            );
            await expect(notAdminBurnCall).to.be.revertedWith("Only Admin");
            const notAdminMoveCall: Promise<any> = master.connect(user).ownedTokenMove(
                preAddress, user.address, caller.address, 1n
            );
            await expect(notAdminMoveCall).to.be.revertedWith("Only Admin");
        })

        it("| Only admin accounts can transfer token ownership", async function () {
            if (detailsEnabled) console.log("");
            const masterAddress: string = await master.getAddress();
            const preAddress: string = await pre.getAddress();

            await master.connect(admin).ownedTokenTransferOwnership(preAddress, admin.address);
            expect(await pre.owner()).to.equal(admin.address);

            // Return the token ownership to the master for the remaining describes
            await pre.connect(admin).transferOwnership(masterAddress);

            // Non-admin accounts can't transfer token ownership
            const notAdminTransferCall: Promise<any> = master.connect(user).ownedTokenTransferOwnership(
                preAddress, user.address
            );
            await expect(notAdminTransferCall).to.be.revertedWith("Only Admin");

        })

        it("| Only admin accounts can rescue ETH held by the master", async function () {
            if (detailsEnabled) console.log("");
            const masterAddress: string = await master.getAddress();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";

            await ethers.provider.send("hardhat_setBalance", [masterAddress, "0xde0b6b3a7640000"]);
            expect(await ethers.provider.getBalance(masterAddress)).to.equal(ethers.parseEther("1"));

            await master.connect(admin).withdraw(emptyAddress);
            expect(await ethers.provider.getBalance(masterAddress)).to.equal(0n);
            // Non-admin accounts can't rescue the ETH held by the master
            await expect(master.connect(user).withdraw(emptyAddress)).to.be.revertedWith("Only Admin");

        })
    })

    describe("Owned Market functions (with test token)", function () {
        let masterAddress: string;
        let preAddress: string;

        it("| Only market operator accounts can create a new prediction market", async function () {
            if (detailsEnabled) console.log("");
            const question: string = 'Initial market';
            const resolutionCriteria: string = 'Initial resolution criteria';
            const imageURL: string = 'https://ipfs.io/ipfs/test123';
            const category: string = 'CRYPTO';
            const outcomes: string[] = ['YES', 'NO'];
            const startTimestamp: number = await getCurrentBlockTimestamp();
            const endTimestamp: number = startTimestamp + 300;  // 5 min market
            const funding = ethers.parseEther('1000');
            const overround: number = 200;  // 200 bps (aka market maker margin)
            const creator: string = admin.address;
            const collateralToken: string = await pre.getAddress();
            const collateralFunder: string = marketOperator.address;
            const marketOracle: string = admin.address;
            const marketSellFeeFactor: number = 100_000; // 0.001% (sellFee=1/sellFeeFactor)

            // Approve PrecogMaster to use MarketOperator PRE
            await pre.connect(marketOperator).approve(
                await master.getAddress(),
                await pre.balanceOf(marketOperator.address)
            );

            // Send market creation tx
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: question, resolutionCriteria: resolutionCriteria, imageURL: imageURL, category: category,
                outcomes: outcomes.join(','), creator: creator, operator: emptyAddress, market: emptyAddress,
                startTimestamp: startTimestamp, endTimestamp: endTimestamp, collateral: collateralToken,
            };
            const marketConfig = {
                oracle: marketOracle, totalOutcomes: outcomes.length, liquidity: funding, overround: overround,
                sellFeeFactor: marketSellFeeFactor, collateralFunding: funding, collateralFunder: collateralFunder
            };
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            const createdMarkets: bigint = await master.createdMarkets();
            const createdMarketId = Number(createdMarkets) - 1;
            const createdMarket: any[] = await master.markets(createdMarketId);
            const marketQuestion = createdMarket[0];
            const marketResolutionCriteria = createdMarket[1];
            const marketImageURL = createdMarket[2];
            const marketCategory = createdMarket[3];
            const marketOutcomes = createdMarket[4];
            const marketCreatorAddress = createdMarket[5];
            const marketOperatorAddress = createdMarket[6];
            const marketAddress = createdMarket[7];
            const marketStart = createdMarket[8];
            const marketEnd = createdMarket[9];
            const marketCollateral = createdMarket[10];

            const createdMarketCollateralInfo = await master.marketCollateralInfo(createdMarketId);
            const marketCollateralAddress = createdMarketCollateralInfo[0];
            const marketCollateralName = createdMarketCollateralInfo[1];
            const marketCollateralSymbol = createdMarketCollateralInfo[2];
            const marketCollateralDecimals = createdMarketCollateralInfo[3];

            const createdMarketSharesInfo: any[] = await master.marketSharesInfo(createdMarketId);
            const marketTotalShares = fromInt128toNumber(createdMarketSharesInfo[0]);
            const marketTotalRedeemedShares = fromInt128toNumber(createdMarketSharesInfo[2]);
            const marketCost = fromInt128toNumber(createdMarketSharesInfo[3]);
            const marketBuys = fromInt128toNumber(createdMarketSharesInfo[4]);
            const marketSells = fromInt128toNumber(createdMarketSharesInfo[5]);

            if (detailsEnabled) {
                console.log(`\t| Market Address: ${marketAddress}`);
                console.log(`\t| Market -> name: ${marketQuestion}, creator: ${marketCreatorAddress}`);
                console.log(`\t| Start: ${marketStart}, End: ${marketEnd}`);
                console.log(`\t| Collateral Address: ${marketCollateralAddress}`);
                console.log(`\t| Collateral -> name: ${marketCollateralName}, decimals: ${marketCollateralDecimals}`);
            }

            expect(createdMarkets).to.equal(2);
            expect(marketQuestion).to.equal(question);
            expect(marketResolutionCriteria).to.equal(resolutionCriteria);
            expect(imageURL).to.equal(marketImageURL);
            expect(marketCategory).to.equal(category);
            expect(marketOutcomes).to.equal(outcomes.toString());
            expect(marketCreatorAddress).to.equal(creator);
            expect(marketOperatorAddress).to.equal(marketOperator.address);
            expect(marketStart).to.equal(startTimestamp);
            expect(marketEnd).to.equal(endTimestamp);
            expect(marketCollateral).to.equal(marketCollateralAddress);
            expect(marketCollateralAddress).to.equal(await pre.getAddress());
            expect(marketCollateralSymbol).to.equal(await pre.symbol());
            expect(marketAddress).to.not.equal(emptyAddress);
            expect(marketTotalShares).to.equal(outcomes.length * Number(ethers.formatEther(funding)));
            expect(marketTotalRedeemedShares).to.equal(0);
            expect(marketCost).to.equal(Number(ethers.formatEther(funding)) * (1 + overround/10_000));
            expect(marketBuys).to.equal(0);
            expect(marketSells).to.equal(0);
            // Non-operator accounts can't create markets
            const notOperatorCreateCall: Promise<any> = master.connect(user).createMarket(marketData, marketConfig);
            await expect(notOperatorCreateCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Only admin accounts can update a created market (with oracle pre-authorization)", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const createdMarketInfo: any[] = await master.markets(marketId);
            const oldCreator: string = createdMarketInfo[5];

            const createdMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const oldOracle: string = createdMarketResultInfo[2];

            const createdMarketSetupInfo: any[] = await master.marketSetupInfo(marketId);
            const oldSellFeeFactor: number = createdMarketSetupInfo[3];

            const nowTimestamp = await getCurrentBlockTimestamp();
            const question: string = 'Market 1';
            const resolutionCriteria: string = 'Resolution criteria 1';
            const imageURL: string = 'https://test.com/image.png';
            const category: string = 'CRYPTO';
            const outcomes: string = 'YES,NO';
            const startTimestamp: number = nowTimestamp;
            const endTimestamp: number = nowTimestamp + 300;
            const emptyCreator: string = "0x0000000000000000000000000000000000000000";  // Field not updated
            const emptyOracle: string = "0x0000000000000000000000000000000000000000";  // Field not updated
            const emptySellFeeFactor: number = -1;  // Field not updated

            // Enable market dates update (with oracle account)
            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', createdMarketInfo[7]);
            await createdMarket.connect(admin).enableDatesUpdate(marketId);

            // Try to update market info
            await master.connect(admin).updateMarket(
                marketId, question, resolutionCriteria, imageURL, category, outcomes,
                emptyCreator, startTimestamp, endTimestamp, emptyOracle, emptySellFeeFactor
            );

            // Re-apply the same values to exercise the oracle / sell fee update paths (no state change)
            await master.connect(admin).updateMarket(
                marketId, question, resolutionCriteria, imageURL, category, outcomes,
                emptyCreator, 0, 0, oldOracle, 100_000
            );

            const marketData: any[] = await master.markets(marketId);
            const marketQuestion = marketData[0];
            const marketResolutionCriteria = marketData[1];
            const marketImageURL = marketData[2];
            const marketCreator = marketData[5];
            const marketAddress = marketData[7];

            const marketResultInfo: any[] = await master.marketResultInfo(marketId);
            const marketOracle: string = marketResultInfo[2];

            const marketSetupInfo: any[] = await master.marketSetupInfo(marketId);
            const marketSellFeeFactor: bigint = marketSetupInfo[3];

            if (detailsEnabled) {
                console.log(`\t| Market: ${marketAddress}`);
                console.log(`\t|   question: ${marketQuestion}, creator: ${marketCreator}`);
                console.log(`\t| oracle: ${marketOracle}, sellFeeFactor: ${fromInt128toNumber(marketSellFeeFactor)}`);
            }

            expect(marketQuestion).to.equal(question);
            expect(marketResolutionCriteria).to.equal(resolutionCriteria);
            expect(marketImageURL).to.equal(imageURL);
            expect(marketCreator).to.equal(oldCreator);
            expect(marketOracle).to.equal(oldOracle);
            expect(marketSellFeeFactor).to.equal(oldSellFeeFactor);
            // Non-admin accounts can't update markets
            const notAdminUpdateCall: Promise<any> = master.connect(user).updateMarket(
                marketId, question, resolutionCriteria, imageURL, category, outcomes,
                emptyCreator, startTimestamp, endTimestamp, emptyOracle, emptySellFeeFactor
            );
            await expect(notAdminUpdateCall).to.be.revertedWith("Only Admin");

            // Update the creator and the oracle (the oracle must be whitelisted)
            await master.connect(admin).updateMarket(
                marketId, "", "", "", "", "", user.address, 0, 0, marketOperator.address, -1
            );
            const updatedMarket: any[] = await master.markets(marketId);
            expect(updatedMarket[5]).to.equal(user.address);
            const updatedResult: any[] = await master.marketResultInfo(marketId);
            expect(updatedResult[2]).to.equal(marketOperator.address);

            // Restore the original creator and oracle for the next tests
            await master.connect(admin).updateMarket(
                marketId, "", "", "", "", "", oldCreator, 0, 0, oldOracle, -1
            );
            // An invalid market id is rejected
            const invalidMarketCall: Promise<any> = master.connect(admin).updateMarket(
                999, "", "", "", "", "", emptyCreator, 0, 0, emptyOracle, -1
            );
            await expect(invalidMarketCall).to.be.revertedWith("Invalid market");
        })

        it("| Accounts can BUY 10 YES shares [outcome=1] on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 1;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = fromInt128toNumber(buyPriceInt128);
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseEther(maxTokenIn.toString());

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await pre.balanceOf(user.address);
            if (detailsEnabled) {
                console.log(`\t| User Balance: ${ethers.formatEther(balanceBefore)} PRE`);
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn} PRE`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare}, buyCost: ${buyCost} PRE`);
            }

            // The master normally holds no balance; fund it to reach the slippage guard
            await pre.connect(admin).transfer(await master.getAddress(), ethers.parseEther("100"));
            const buyCostTooHighCall: Promise<any> = master.connect(user).ownedMarketBuy(
                marketId, outcome, sharesAmount, 1
            );
            await expect(buyCostTooHighCall).to.be.revertedWith("Buy cost too high");

            // Use the exact cost as the cap, so the master has nothing to refund
            const exactMaxAmountIn: bigint = await master.connect(user).ownedMarketBuy.staticCall(
                marketId, outcome, sharesAmount, maxAmountIn
            );
            const balanceBeforeExactBuy: bigint = await pre.balanceOf(user.address);
            await master.connect(user).ownedMarketBuy(marketId, outcome, sharesAmount, exactMaxAmountIn);
            const balanceAfterExactBuy: bigint = await pre.balanceOf(user.address);
            expect(balanceBeforeExactBuy - balanceAfterExactBuy).be.equal(exactMaxAmountIn);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await pre.balanceOf(user.address);
            const preTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatEther(preTokenCost / BigInt(shares));
            const tokenCost: string = ethers.formatEther(preTokenCost);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} PRE`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(totalBuys).be.equal(1);
            expect(totalShares).be.equal(2010);

            // Invalid outcomes and amounts (0 = no slippage check, so the market validates)
            const market0 = await ethers.getContractAt("PrecogMarketV8", (await master.markets(marketId))[7]);
            await expect(market0.connect(user).buy(0, fromNumberToInt128(1), 0)).to.be.revertedWith("Invalid outcome");
            await expect(market0.connect(user).buy(3, fromNumberToInt128(1), 0)).to.be.revertedWith("Invalid outcome");
            await expect(market0.connect(user).buy(1, 0, 0)).to.be.revertedWith("Invalid amount");
        })

        it("| Accounts can BUY 10 NO shares [outcome=2] on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 1;
            const outcome: number = 2;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = fromInt128toNumber(buyPriceInt128);
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseEther(maxTokenIn.toString());

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await pre.balanceOf(user.address);
            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn} PRE`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare}, buyCost: ${buyCost} PRE`);
            }

            // Send BUY call as a random user
            await master.connect(user).ownedMarketBuy(marketId, outcome, sharesAmount, maxAmountIn);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await pre.balanceOf(user.address);
            const preTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare = ethers.formatEther(preTokenCost / BigInt(shares));
            const tokenCost: string = ethers.formatEther(preTokenCost);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} PRE`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(totalBuys).be.equal(2);
            expect(totalShares).be.equal(2020);
        })

        it("| Accounts can SELL 5 YES shares [outcome=1] on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 5;
            const marketId: number = 1;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price and calculate min token return
            const sellPriceInt128: bigint = await master.marketSellPrice(marketId, outcome, sharesAmount);
            const sellReturn: number = fromInt128toNumber(sellPriceInt128);
            const minTokenOut: number = sellReturn * 0.999  // Add 0.1% of slippage
            const minAmountOut: bigint = ethers.parseEther(minTokenOut.toString());

            // Calculate expected returns (to be compared after)
            const returnPerShare: number = sellReturn / shares;
            const balanceBefore: bigint = await pre.balanceOf(user.address);
            if (detailsEnabled) {
                console.log(`\t| Selling: outcome=${outcome}, amount=${shares}, minOut=${minTokenOut} PRE`);
                console.log(`\t| Expected -> sellPrice: ${returnPerShare}, sellReturn: ${sellReturn} PRE`);
            }

            // Send SELL call as a random user
            const sellReturnTooLowCall: Promise<any> = master.connect(user).marketSell(
                marketId, outcome, sharesAmount, ethers.parseEther("1000")
            );
            await expect(sellReturnTooLowCall).to.be.revertedWith("Sell return too low");

            // Send SELL call as a random user
            await master.connect(user).marketSell(marketId, outcome, sharesAmount, minAmountOut);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await pre.balanceOf(user.address);
            const preTokenReturn: bigint = balanceAfter - balanceBefore;
            const costPerShare: string = ethers.formatEther(preTokenReturn / BigInt(shares));
            const tokenReturn: string = ethers.formatEther(preTokenReturn);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> sellPrice: ${costPerShare}, sellReturn: ${tokenReturn} PRE`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(totalSells).be.equal(1);
            expect(totalShares).be.equal(2015);

            // Invalid amounts and accounts without shares are rejected
            const invalidAmountCall: Promise<any> = master.connect(admin).marketSell(marketId, outcome, 0, 0);
            await expect(invalidAmountCall).to.be.revertedWith("Invalid amount");
            const insufficientSharesCall: Promise<any> = master.connect(admin).marketSell(
                marketId, outcome, fromNumberToInt128(1), 0
            );
            await expect(insufficientSharesCall).to.be.revertedWith("Insufficient shares");
        })

        it("| Accounts can SELL 10 NO shares [outcome=2] on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 1;
            const outcome: number = 2;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price/token cost
            const sellPriceInt128: bigint = await master.marketSellPrice(marketId, outcome, sharesAmount);
            const sellReturn: number = fromInt128toNumber(sellPriceInt128);
            const minTokenOut: number = sellReturn * 0.999  // Add 0.1% of slippage
            const minAmountOut: bigint = ethers.parseEther(minTokenOut.toString());

            const sellPricePerShare: number = sellReturn / shares;
            const balanceBefore: bigint = await pre.balanceOf(user.address);
            if (detailsEnabled) {
                console.log(`\t| Selling: outcome=${outcome}, amount=${shares}, minOut=${minTokenOut} PRE`);
                console.log(`\t| Expected -> sellPrice: ${sellPricePerShare}, sellReturn: ${sellReturn} PRE`);
            }

            await master.connect(user).marketSell(marketId, outcome, sharesAmount, minAmountOut);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await pre.balanceOf(user.address);
            const preTokenReturn: bigint = balanceAfter - balanceBefore;
            const costPerShare: string = ethers.formatEther(preTokenReturn / BigInt(shares));
            const tokenReturn: string = ethers.formatEther(preTokenReturn);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> sellPrice: ${costPerShare}, sellReturn: ${tokenReturn} PRE`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(totalSells).be.equal(2);
            expect(totalShares).be.equal(2005);
        })

        it("| Caller accounts can BUY YES shares [outcome=1] on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 1;
            const marketId: number = 1;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price/token cost
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = fromInt128toNumber(buyPriceInt128);
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseEther(maxTokenIn.toString());

            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await pre.balanceOf(caller.address);
            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn} PRE`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare}, buyCost: ${buyCost} PRE`);
            }

            await master.connect(caller).ownedMarketBuy(marketId, outcome, sharesAmount, maxAmountIn);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await pre.balanceOf(caller.address);
            const preTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare = ethers.formatEther(preTokenCost / BigInt(shares));
            const tokenCost: string = ethers.formatEther(preTokenCost);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} PRE`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(totalBuys).be.equal(3);
        })

        it("| Market trades reject invalid outcomes and fractional amounts", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const oneShare: bigint = fromNumberToInt128(1);
            const halfShare: bigint = (BigInt(2) ** BigInt(64)) / 2n;  // 0.5 shares in 64.64
            const maxAmountIn: bigint = ethers.parseEther("10");

            // The master pulls the max amount in first, so the buyer needs allowance
            await pre.connect(user).approve(await master.getAddress(), maxAmountIn);

            const invalidOutcomeBuy: Promise<any> = master.connect(user).marketBuy(
                marketId, 0, oneShare, maxAmountIn
            );
            await expect(invalidOutcomeBuy).to.be.revertedWith("Invalid outcome");
            const highOutcomeBuy: Promise<any> = master.connect(user).marketBuy(
                marketId, 3, oneShare, maxAmountIn
            );
            await expect(highOutcomeBuy).to.be.revertedWith("Invalid outcome");
            const fractionalBuy: Promise<any> = master.connect(user).marketBuy(
                marketId, 1, halfShare, maxAmountIn
            );
            await expect(fractionalBuy).to.be.revertedWith("Invalid amount");

            const invalidOutcomeSell: Promise<any> = master.connect(user).marketSell(
                marketId, 0, oneShare, 0
            );
            await expect(invalidOutcomeSell).to.be.revertedWith("Invalid outcome");
            const highOutcomeSell: Promise<any> = master.connect(user).marketSell(
                marketId, 3, oneShare, 0
            );
            await expect(highOutcomeSell).to.be.revertedWith("Invalid outcome");
            const fractionalSell: Promise<any> = master.connect(user).marketSell(
                marketId, 1, halfShare, 0
            );
            await expect(fractionalSell).to.be.revertedWith("Invalid amount");
            // Price views enforce the same outcome / amount bounds
            await expect(master.marketBuyPrice(marketId, 0, oneShare)).to.be.revertedWith("Invalid outcome");
            await expect(master.marketBuyPrice(marketId, 1, 0n)).to.be.revertedWith("Invalid amount");
            await expect(master.marketSellPrice(marketId, 0, oneShare)).to.be.revertedWith("Invalid outcome");
            await expect(master.marketSellPrice(marketId, 1, 0n)).to.be.revertedWith("Invalid amount");
        })

        it("| Only the market owner can call the market owner functions", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const marketInfo: any[] = await master.markets(marketId);
            const createdMarket: PrecogMarketV8 = await ethers.getContractAt("PrecogMarketV8", marketInfo[7]);
            const oneShare: bigint = fromNumberToInt128(1);

            const buyForCall: Promise<any> = createdMarket.connect(user).buyFor(
                user.address, user.address, 1, oneShare
            );
            await expect(buyForCall).to.be.revertedWith("Only owner");
            const sellForCall: Promise<any> = createdMarket.connect(user).sellFor(
                user.address, user.address, 1, oneShare
            );
            await expect(sellForCall).to.be.revertedWith("Only owner");
            const redeemForCall: Promise<any> = createdMarket.connect(user).redeemFor(user.address);
            await expect(redeemForCall).to.be.revertedWith("Only owner");
            const updateDatesCall: Promise<any> = createdMarket.connect(user).updateDates(0, 0);
            await expect(updateDatesCall).to.be.revertedWith("Only owner");
            const updateFeeCall: Promise<any> = createdMarket.connect(user).updateSellFeeFactor(1);
            await expect(updateFeeCall).to.be.revertedWith("Only owner");
            const withdrawAvailableCall: Promise<any> = createdMarket.connect(user).withdrawAvailableCollateral(
                user.address
            );
            await expect(withdrawAvailableCall).to.be.revertedWith("Only owner");
            const withdrawCall: Promise<any> = createdMarket.connect(user).withdraw(user.address);
            await expect(withdrawCall).to.be.revertedWith("Only owner");
            const transferCall: Promise<any> = createdMarket.connect(user).transferOwnership(user.address);
            await expect(transferCall).to.be.revertedWith("Only owner");
            const setupCall: Promise<any> = createdMarket.connect(user).setup(0, admin.address, 2, 1, 200);
            await expect(setupCall).to.be.revertedWith("Only owner");
            const setupVLCall: Promise<any> = createdMarket.connect(user).setupVL(
                0, admin.address, 2, 1, 200, 1
            );
            await expect(setupVLCall).to.be.revertedWith("Only owner");
        })

        it("| Accounts can't redeem shares before results are reported", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const tx: Promise<any> = master.connect(user).marketRedeemShares(marketId);

            await expect(tx).to.be.revertedWith("Market not closed");
            const marketInfo: any[] = await master.markets(marketId);
            const createdMarket: PrecogMarketV8 = await ethers.getContractAt("PrecogMarketV8", marketInfo[7]);
            const redeemBatchCall: Promise<any> = createdMarket.connect(admin).redeemBatch([user.address]);
            await expect(redeemBatchCall).to.be.revertedWith("Market not closed");
        })

        it("| Only the registered oracle can report the last outcome [outcome=2] on a market", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const resultOutcome: number = 2;

            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];
            const startTimestamp: bigint = marketInfo[8];
            const endTimestamp: bigint = marketInfo[9];

            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
            const oracle: string = await createdMarket.oracle();

            const initialMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const initialResult: bigint = initialMarketResultInfo[0];
            const initialCloseTimestamp: bigint = initialMarketResultInfo[1];
            const initialReporter: string = initialMarketResultInfo[2];

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}`);
                console.log(`\t| Created Market: ${await createdMarket.getAddress()}`);
                console.log(`\t| Oracle: ${oracle}`);
                console.log(`\t| StartTimestamp: ${startTimestamp}, EndTimestamp=${endTimestamp}`);
                console.log(`\t| Initial -> CloseTimestamp: ${initialCloseTimestamp}, Result=${initialResult}`);
            }

            // The user sold all NO shares earlier; buy a last-outcome position for the redeem tests
            const userBuyPrice: bigint = await master.marketBuyPrice(
                marketId, 2, fromNumberToInt128(10)
            );
            const userMaxIn: bigint = ethers.parseEther(
                (fromInt128toNumber(userBuyPrice) * 1.001).toString()
            );
            await master.connect(user).ownedMarketBuy(marketId, 2, fromNumberToInt128(10), userMaxIn);

            // The caller needs a last-outcome position for the batch redeem test
            const callerOutcome: number = 2;
            const preAddress: string = await pre.getAddress();
            await master.connect(admin).ownedTokenMint(preAddress, caller.address, ethers.parseEther("1"));
            const callerBuyPrice: bigint = await master.marketBuyPrice(
                marketId, callerOutcome, fromNumberToInt128(1)
            );
            const callerMaxIn: bigint = ethers.parseEther(
                (fromInt128toNumber(callerBuyPrice) * 1.001).toString()
            );
            await master.connect(caller).ownedMarketBuy(marketId, callerOutcome, fromNumberToInt128(1), callerMaxIn);

            // Move local chain next block timestamp to be higher than endTimestamp of the market
            await ethers.provider.send("evm_setNextBlockTimestamp", [Number(endTimestamp) + 1]);

            // A random account can't report the result (checked first)
            const reportTx = createdMarket.connect(user).reportResult(marketId, resultOutcome);
            await expect(reportTx).to.be.revertedWith("Only oracle");

            // Report the result with the market's registered oracle
            await createdMarket.connect(admin).reportResult(marketId, resultOutcome);

            // Get final result information
            const finalMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const finalResult: bigint = finalMarketResultInfo[0];
            const finalCloseTimestamp: bigint = finalMarketResultInfo[1];
            const finalReporter: string = finalMarketResultInfo[2];

            if (detailsEnabled) {
                console.log(`\t|   Final -> CloseTimestamp: ${finalCloseTimestamp}, Result=${finalResult}`);
                console.log(`\t| Reporter: ${finalReporter}`);
            }

            expect(initialResult).be.equal(0);
            expect(initialCloseTimestamp).be.equal(0);
            expect(initialReporter).be.equal(oracle);
            expect(finalResult).be.equal(resultOutcome);
            expect(finalCloseTimestamp).be.greaterThan(endTimestamp);
            expect(finalReporter).be.equal(oracle);
        })

        it("| Accounts can redeem shares after results are reported", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const balanceBefore: bigint = await pre.balanceOf(user.address);
            const userAccountInfoBefore: any[] = await master.marketAccountInfo(marketId, user.address);
            const resultOutcome: number = Number((await master.marketResultInfo(marketId))[0]);
            const sharesToRedeem = userAccountInfoBefore[5][resultOutcome];
            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}, Account: ${user.address}`);
                console.log(`\t| SharesToRedeem: ${ethers.formatEther(sharesToRedeem)} [outcome=${resultOutcome}]`);
            }

            // Empty redemptions are rejected
            await expect(master.connect(admin).marketRedeemShares(marketId)).to.be.revertedWith("Nothing to redeem");

            await master.connect(user).marketRedeemShares(marketId);

            const accountAccountInfoAfter: any[] = await master.marketAccountInfo(marketId, user.address);
            const redeemedShares: number = accountAccountInfoAfter[4];
            const balanceAfter: bigint = await pre.balanceOf(user.address);
            const balanceRedeemed: bigint = balanceAfter - balanceBefore;
            if (detailsEnabled) {
                console.log(`\t| BalanceRedeemed: ${ethers.formatEther(balanceRedeemed)} PRE`);
                console.log(`\t| RedeemedShares: ${ethers.formatEther(redeemedShares)} shares`);
            }

            expect(sharesToRedeem).be.equal(balanceRedeemed);
            expect(redeemedShares).be.equal(sharesToRedeem);

            // Repeated redemptions are rejected
            const alreadyRedeemedCall: Promise<any> = master.connect(user).marketRedeemShares(marketId);
            await expect(alreadyRedeemedCall).to.be.revertedWith("Shares already redeemed");
        })

        it("| Only the registered oracle can redeemShares for a list of accounts", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 1;
            const marketInfo: any[] = await master.markets(marketId);
            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketInfo[7]);
            const oracle: string = await createdMarket.oracle();
            const userAccountInfoBefore: any[] = await master.marketAccountInfo(marketId, caller.address);
            const resultOutcome: number = Number((await master.marketResultInfo(marketId))[0]);
            const sharesToRedeem = userAccountInfoBefore[5][resultOutcome];

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}, Oracle: ${oracle}`);
                console.log(`\t| Caller shares: ${ethers.formatEther(sharesToRedeem)} [outcome=${resultOutcome}]`);
            }

            // Note: do not matter if the 'user' already redeemed. This should work with NO revert
            const accounts: string[] = [user.address, caller.address];

            // A random account can't trigger batch redeems
            const invalidRedeemCall: Promise<any> = createdMarket.connect(user).redeemBatch(accounts);
            await expect(invalidRedeemCall).to.be.revertedWith("Only oracle or owner");

            await createdMarket.connect(admin).redeemBatch(accounts);

            // Get shares info about `user` and `caller`
            const userAccountInfoAfter: any[] = await master.marketAccountInfo(marketId, user.address);
            const userHasRedeemed: boolean = Boolean(userAccountInfoAfter[4] > 0);
            const callerAccountInfoAfter: any[] = await master.marketAccountInfo(marketId, caller.address);
            const callerHasRedeemed: boolean = Boolean(callerAccountInfoAfter[4] > 0);
            const callerRedeemedShares = callerAccountInfoAfter[4]
            if (detailsEnabled) {
                console.log(`\t| userHasRedeemed: ${userHasRedeemed}`);
                console.log(`\t| callerHasRedeemed: ${callerHasRedeemed}`);
                console.log(`\t| Caller Redeemed Shares: ${ethers.formatEther(callerRedeemedShares)}`);
            }

            expect(userHasRedeemed).to.be.true;
            expect(callerHasRedeemed).to.be.true;
            expect(callerRedeemedShares).to.equal(sharesToRedeem);

            // Batches are limited to 100 accounts
            const tooManyAccounts: string[] = new Array(101).fill(user.address);
            const tooManyAccountsCall: Promise<any> = createdMarket.connect(admin).redeemBatch(tooManyAccounts);
            await expect(tooManyAccountsCall).to.be.revertedWith("Batch too large");
        })

        it("| Set up the shared token for the market validation tests", async function () {
            if (detailsEnabled) console.log("");
            // The shared master and base market host the validation markets
            // Market ids are fixed by creation order (the whole file runs in order)
            masterAddress = await master.getAddress();
            preAddress = await pre.getAddress();

            // Fund enough markets for all the validation tests below (11 x 1000)
            await master.connect(admin).ownedTokenMint(
                preAddress, marketOperator.address, ethers.parseEther("20000")
            );
            await pre.connect(marketOperator).approve(masterAddress, ethers.MaxUint256);

            if (detailsEnabled) {
                console.log(`\t| Master: ${masterAddress}`);
                console.log(`\t| Token: ${preAddress}`);
            }
            expect(await pre.owner()).to.equal(masterAddress);
            expect(Number(await master.createdMarkets())).be.equal(2);
        })

        it("| Buying market shares reverts on an invalid market", async function () {
            if (detailsEnabled) console.log("");

            if (detailsEnabled) {
                console.log(`\t| Master: ${masterAddress}`);
                console.log(`\t| Buying on unknown market id: 1000000 (collateral resolves to the zero address)`);
            }

            // The collateral resolves to the zero address, so the low-level token call reverts
            const call: Promise<any> = master.connect(user).marketBuy(
                1_000_000, 1, fromNumberToInt128(1), 1
            );
            await expect(call).to.be.reverted;
        })

        it("| Buying market shares with no needed collateral balance reverts", async function () {
            if (detailsEnabled) console.log("");

            // Fund the buyer through the master
            const funding: bigint = ethers.parseEther("1000");
            await master.connect(admin).ownedTokenMint(preAddress, user.address, ethers.parseEther("10"));

            const startTimestamp: number = await getCurrentBlockTimestamp();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Self contained market", resolutionCriteria: "Self contained criteria",
                imageURL: "", category: "", outcomes: "YES,NO",
                creator: admin.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: startTimestamp, endTimestamp: startTimestamp + 300, collateral: preAddress,
            };
            const marketConfig = {
                oracle: admin.address, totalOutcomes: 2, liquidity: funding, overround: 200,
                sellFeeFactor: 100_000, collateralFunding: funding,
                collateralFunder: marketOperator.address,
            };
            const marketId: number = 2;
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            if (detailsEnabled) {
                console.log(`\t| Master: ${masterAddress}, Token: ${preAddress}`);
                console.log(`\t| Created market id ${marketId} collateralized with the test token`);
                console.log(`\t| User balance: ${ethers.formatEther(await pre.balanceOf(user.address))} tokens`);
            }

            // Approve the master to spend more than the user owns and try to buy
            await pre.connect(user).approve(masterAddress, ethers.parseEther("100000"));
            const call: Promise<any> = master.connect(user).marketBuy(
                marketId, 1, fromNumberToInt128(1), ethers.parseEther("100000")
            );
            await expect(call).to.be.revertedWith("ERC20: transfer amount exceeds balance");
        })

        it("| Only caller accounts can create a custom market and trade directly on it", async function () {
            if (detailsEnabled) console.log("");

            // Custom markets are caller-only and require a whitelisted oracle and funder
            const funding: bigint = ethers.parseEther("1000");

            const nowTimestamp: number = await getCurrentBlockTimestamp();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Custom market", resolutionCriteria: "Custom market criteria",
                imageURL: "", category: "", outcomes: "YES,NO",
                creator: caller.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: nowTimestamp, endTimestamp: nowTimestamp + 300, collateral: preAddress,
            };
            const marketConfig = {
                oracle: admin.address, totalOutcomes: 2, liquidity: funding, overround: 200,
                sellFeeFactor: -1, collateralFunding: funding,
                collateralFunder: marketOperator.address,
            };
            const marketId: number = 3;
            await master.connect(caller).createCustomMarket(marketData, marketConfig);
            expect(Number(await master.createdMarkets())).be.equal(marketId + 1);

            // A negative sell fee factor skips the update and keeps the market default
            const setupInfo: any[] = await master.marketSetupInfo(marketId);
            expect(Number(fromInt128toNumber(setupInfo[3]))).be.equal(100_000);

            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];
            const market = await ethers.getContractAt("PrecogMarketV8", marketAddress);

            // Direct market trades enforce their own slippage limits
            await master.connect(admin).ownedTokenMint(preAddress, user.address, ethers.parseEther("100"));
            await pre.connect(user).approve(marketAddress, ethers.parseEther("100"));

            const buyCostTooHighCall: Promise<any> = market.connect(user).buy(1, fromNumberToInt128(1), 1);
            await expect(buyCostTooHighCall).to.be.revertedWith("Buy cost too high");
            await market.connect(user).buy(1, fromNumberToInt128(1), ethers.parseEther("10"));
            const sellReturnTooLowCall: Promise<any> = market.connect(user).sell(
                1, fromNumberToInt128(1), ethers.parseEther("1000")
            );
            await expect(sellReturnTooLowCall).to.be.revertedWith("Sell return too low");
            // Non-caller accounts can't create custom markets
            const notCallerCreateCall: Promise<any> = master.connect(marketOperator).createCustomMarket(
                marketData, marketConfig
            );
            await expect(notCallerCreateCall).to.be.revertedWith("Only Caller");

        })

        it("| Only admin accounts can rescue stray tokens and transfer market ownership", async function () {
            if (detailsEnabled) console.log("");

            const funding: bigint = ethers.parseEther("1000");

            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Custom market", resolutionCriteria: "Custom market criteria",
                imageURL: "", category: "", outcomes: "YES,NO",
                creator: caller.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: preAddress,
            };
            const marketConfig = {
                oracle: admin.address, totalOutcomes: 2, liquidity: funding, overround: 200,
                sellFeeFactor: 100_000, collateralFunding: funding,
                collateralFunder: marketOperator.address,
            };
            const marketId: number = 4;
            await master.connect(caller).createCustomMarket(marketData, marketConfig);

            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];
            const market = await ethers.getContractAt("PrecogMarketV8", marketAddress);

            // Buy 10 YES shares directly and close the market (no end date was set)
            await master.connect(admin).ownedTokenMint(preAddress, user.address, ethers.parseEther("100"));
            await pre.connect(user).approve(marketAddress, ethers.parseEther("100"));
            await market.connect(user).buy(1, fromNumberToInt128(10), ethers.parseEther("100"));
            await market.connect(admin).reportResult(marketId, 1);

            // Winning shares can be redeemed directly on the market instance
            const userBalanceBefore: bigint = await pre.balanceOf(user.address);
            await market.connect(user).redeemShares();
            expect(await pre.balanceOf(user.address)).to.equal(userBalanceBefore + ethers.parseEther("10"));

            // Stray tokens can be rescued through the master (the collateral token is rejected)
            const FakeUSDC = await ethers.getContractFactory("FakeUSDC");
            const stray = await FakeUSDC.deploy(admin.address);
            const strayAddress = await stray.getAddress();
            await stray.connect(admin).mint(marketAddress, 1_000_000n);

            await master.connect(admin).marketWithdraw(marketId, strayAddress);
            expect(await stray.balanceOf(masterAddress)).to.equal(1_000_000n);
            const invalidTokenCall: Promise<any> = master.connect(admin).marketWithdraw(marketId, preAddress);
            await expect(invalidTokenCall).to.be.revertedWith("Invalid token");

            // ETH forced into the market can't be rescued: the master can't receive ETH
            await ethers.provider.send("hardhat_setBalance", [marketAddress, "0xde0b6b3a7640000"]);
            const ethRescueCall: Promise<any> = master.connect(admin).marketWithdraw(marketId, emptyAddress);
            await expect(ethRescueCall).to.be.revertedWith("ETH withdraw failed");

            await master.connect(admin).marketTransferOwnership(marketId, user.address);
            expect(await market.owner()).to.equal(user.address);
            // Non-admin accounts can't rescue tokens or transfer the market ownership
            const notAdminWithdrawCall: Promise<any> = master.connect(user).marketWithdraw(marketId, strayAddress);
            await expect(notAdminWithdrawCall).to.be.revertedWith("Only Admin");
            const notAdminOwnershipCall: Promise<any> = master.connect(user).marketTransferOwnership(
                marketId, user.address
            );
            await expect(notAdminOwnershipCall).to.be.revertedWith("Only Admin");

        })

        it("| Market Operator accounts can't create an invalid market", async function () {
            if (detailsEnabled) console.log("");

            const funding: bigint = ethers.parseEther("1000");
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const nowTimestamp: number = await getCurrentBlockTimestamp();
            const marketData = {
                question: "Valid market", resolutionCriteria: "Valid criteria", imageURL: "", category: "",
                outcomes: "YES,NO", creator: marketOperator.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: nowTimestamp, endTimestamp: nowTimestamp + 300, collateral: preAddress,
            };
            const marketConfig = {
                oracle: marketOperator.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 100_000, collateralFunding: funding, collateralFunder: marketOperator.address,
            };

            // Sanity check: the whitelisted setup can create a valid market
            // (markets 2..4 were created by the previous tests)
            const marketsBefore: number = 5;
            await master.connect(marketOperator).createMarket(marketData, marketConfig);
            expect(Number(await master.createdMarkets())).be.equal(marketsBefore + 1);
            const validMarketInfo: any[] = await master.markets(marketsBefore);
            expect(validMarketInfo[7]).to.not.equal(emptyAddress);

            // Market data
            const invalidQuestionCall: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, question: ""}, marketConfig
            );
            await expect(invalidQuestionCall).to.be.revertedWith("Invalid question");
            const invalidResolutionCriteriaCall: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, resolutionCriteria: ""}, marketConfig
            );
            await expect(invalidResolutionCriteriaCall).to.be.revertedWith("Invalid resolution criteria");
            const invalidOutcomesCall: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, outcomes: ""}, marketConfig
            );
            await expect(invalidOutcomesCall).to.be.revertedWith("Invalid outcomes");
            const invalidDatesCall: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, startTimestamp: nowTimestamp + 300, endTimestamp: nowTimestamp}, marketConfig
            );
            await expect(invalidDatesCall).to.be.revertedWith("Invalid dates");

            // Whitelists: collateral (fake token and code-less address) and oracle
            const PRE = await ethers.getContractFactory("PrecogToken");
            const fakeToken = await PRE.deploy(masterAddress);
            const collateralNotAllowedCall: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, collateral: await fakeToken.getAddress()}, marketConfig
            );
            await expect(collateralNotAllowedCall).to.be.revertedWith("Collateral not allowed");

            await master.connect(admin).addAllowedCollateral(user.address);
            const codeLessCollateralCall: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, collateral: user.address}, marketConfig
            );
            await expect(codeLessCollateralCall).to.be.reverted;
            await master.connect(admin).removeAllowedCollateral(user.address);

            const oracleNotAllowedCall: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, oracle: caller.address}
            );
            await expect(oracleNotAllowedCall).to.be.revertedWith("Oracle not allowed");

            // Funding and market limits
            const invalidFunderCall: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, collateralFunder: admin.address}
            );
            await expect(invalidFunderCall).to.be.revertedWith("Invalid funder");
            const invalidLiquidityCall: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, liquidity: funding - 1n}
            );
            await expect(invalidLiquidityCall).to.be.revertedWith("Invalid liquidity");

            await master.connect(admin).setMarketMinOverround(1_000);
            const invalidOverroundCall: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, marketConfig
            );
            await expect(invalidOverroundCall).to.be.revertedWith("Invalid overround");
            await master.connect(admin).setMarketMinOverround(0);
            await master.connect(admin).setMarketMinSellFeeFactor(50_000);
            const invalidSellFeeFactorCall: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, sellFeeFactor: 1_000}
            );
            await expect(invalidSellFeeFactorCall).to.be.revertedWith("Invalid sell fee factor");

            // The market implementation re-validates its setup bounds
            await master.connect(admin).setMarketMinOverround(0);
            await master.connect(admin).setMarketMinSellFeeFactor(0);
            const invalidOutcomesCall2: Promise<any> = master.connect(marketOperator).createMarket(
                {...marketData, outcomes: "YES"}, {...marketConfig, totalOutcomes: 1}
            );
            await expect(invalidOutcomesCall2).to.be.revertedWith("Invalid outcomes");
            const invalidOverroundCall2: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, overround: 199}
            );
            await expect(invalidOverroundCall2).to.be.revertedWith("Invalid overround");
            const invalidLiquidityCall2: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, liquidity: 1n, collateralFunding: 1n}
            );
            await expect(invalidLiquidityCall2).to.be.revertedWith("Invalid liquidity");

            // Virtual liquidity markets must fund at least the max theoretical loss
            const invalidFundingCall: Promise<any> = master.connect(marketOperator).createMarket(
                marketData, {...marketConfig, liquidity: funding, collateralFunding: 1n}
            );
            await expect(invalidFundingCall).to.be.revertedWith("Invalid funding");

            // Trusted callers: same whitelists plus the caller role
            const oracleNotAllowedCall2: Promise<any> = master.connect(caller).createCustomMarket(
                marketData, {...marketConfig, oracle: caller.address}
            );
            await expect(oracleNotAllowedCall2).to.be.revertedWith("Oracle not allowed");
            const notAllowedFunderCall: Promise<any> = master.connect(caller).createCustomMarket(
                marketData, {...marketConfig, collateralFunder: user.address}
            );
            await expect(notAllowedFunderCall).to.be.revertedWith("Not allowed funder");
            const onlyCallerCall: Promise<any> = master.connect(marketOperator).createCustomMarket(
                marketData, marketConfig
            );
            await expect(onlyCallerCall).to.be.revertedWith("Only Caller");

            // The market implementation can only be initialized once
            await expect(market.initialize(preAddress)).to.be.revertedWith("Already initialized");
        })

        it("| Only admin accounts can manage whitelists and market config", async function () {
            if (detailsEnabled) console.log("");

            // Whitelists and config are admin-only
            const addCollateralCall: Promise<any> = master.connect(user).addAllowedCollateral(caller.address);
            await expect(addCollateralCall).to.be.revertedWith("Only Admin");
            const removeCollateralCall: Promise<any> = master.connect(user).removeAllowedCollateral(preAddress);
            await expect(removeCollateralCall).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).addAllowedOracle(caller.address)).to.be.revertedWith("Only Admin");
            const removeOracleCall: Promise<any> = master.connect(user).removeAllowedOracle(
                marketOperator.address
            );
            await expect(removeOracleCall).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).addAllowedReceiver(caller.address)).to.be.revertedWith("Only Admin");
            const removeReceiverCall: Promise<any> = master.connect(user).removeAllowedReceiver(
                marketOperator.address
            );
            await expect(removeReceiverCall).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).addOwnedCollateral(preAddress)).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).setMarketMinOverround(1)).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).setMarketMinSellFeeFactor(1)).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).setProtocolFeeFactor(1)).to.be.revertedWith("Only Admin");

            // Entries can't be duplicated and must exist to be removed
            await expect(master.connect(admin).addAllowedCollateral(preAddress)).to.be.reverted;
            await expect(master.connect(admin).removeAllowedCollateral(caller.address)).to.be.reverted;
            await expect(master.connect(admin).addAllowedOracle(marketOperator.address)).to.be.reverted;
            await expect(master.connect(admin).removeAllowedOracle(caller.address)).to.be.reverted;
            await expect(master.connect(admin).addAllowedReceiver(marketOperator.address)).to.be.reverted;
            await expect(master.connect(admin).removeAllowedReceiver(caller.address)).to.be.reverted;

            // Owned collaterals must be owned by the master
            const PRE = await ethers.getContractFactory("PrecogToken");
            const ownedToken = await PRE.deploy(masterAddress);
            const ownedTokenAddress = await ownedToken.getAddress();
            await master.connect(admin).addOwnedCollateral(ownedTokenAddress);
            expect(await master.ownedCollaterals(ownedTokenAddress)).to.be.true;

            // Owned collaterals can't be duplicated and must exist to be removed
            await expect(master.connect(admin).addOwnedCollateral(ownedTokenAddress)).to.be.reverted;
            await expect(master.connect(admin).removeOwnedCollateral(user.address)).to.be.reverted;

            // The base market can only be set by an admin
            await expect(master.connect(user).setBaseMarket(user.address)).to.be.revertedWith("Only Admin");
            await expect(master.connect(user).removeOwnedCollateral(preAddress)).to.be.revertedWith("Only Admin");

            const externalToken = await PRE.deploy(admin.address);
            const addOwnedCollateralCall: Promise<any> = master.connect(admin).addOwnedCollateral(
                await externalToken.getAddress()
            );
            await expect(addOwnedCollateralCall).to.be.reverted;
        })

        it("| Locked masters reject buys", async function () {
            if (detailsEnabled) console.log("");
            const PrecogMaster = await ethers.getContractFactory("PrecogMasterV8M");
            const lockedMaster = await PrecogMaster.deploy(admin.address);
            const lockedCall: Promise<any> = lockedMaster.connect(user).marketBuy(0, 1, fromNumberToInt128(1), 1);
            await expect(lockedCall).to.be.revertedWith("Locked");
        })

        it("| Buying with a non-owned collateral reverts", async function () {
            if (detailsEnabled) console.log("");

            const funding: bigint = ethers.parseEther("1000");
            const nowTimestamp: number = await getCurrentBlockTimestamp();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Valid market", resolutionCriteria: "Valid criteria", imageURL: "", category: "",
                outcomes: "YES,NO", creator: marketOperator.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: nowTimestamp, endTimestamp: nowTimestamp + 300, collateral: preAddress,
            };
            const marketConfig = {
                oracle: marketOperator.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 100_000, collateralFunding: funding, collateralFunder: marketOperator.address,
            };
            const marketId: number = 6;
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            await master.connect(admin).removeOwnedCollateral(preAddress);
            const notOwnedCollateralCall: Promise<any> = master.connect(user).ownedMarketBuy(
                marketId, 1, fromNumberToInt128(1), ethers.parseEther("1")
            );
            await expect(notOwnedCollateralCall).to.be.revertedWith("Not owned collateral");
            await master.connect(admin).addOwnedCollateral(preAddress);
        })

        it("| Market lifecycle and config guards reject invalid operations", async function () {
            if (detailsEnabled) console.log("");

            const funding: bigint = ethers.parseEther("1000");
            const nowTimestamp: number = await getCurrentBlockTimestamp();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Valid market", resolutionCriteria: "Valid criteria", imageURL: "", category: "",
                outcomes: "YES,NO", creator: marketOperator.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: preAddress,
            };
            const marketConfig = {
                oracle: marketOperator.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 100_000, collateralFunding: funding, collateralFunder: marketOperator.address,
            };

            // Open market (no dates, open until reported)
            const openMarketId: number = 7;
            await master.connect(marketOperator).createMarket(marketData, marketConfig);
            const openMarket = await ethers.getContractAt(
                "PrecogMarketV8", (await master.markets(openMarketId))[7]
            );

            // Future window
            const futureMarketId: number = 8;
            await master.connect(marketOperator).createMarket(
                {...marketData, startTimestamp: nowTimestamp + 300, endTimestamp: nowTimestamp + 600}, marketConfig
            );
            const futureMarket = await ethers.getContractAt(
                "PrecogMarketV8", (await master.markets(futureMarketId))[7]
            );
            const notStartedCall: Promise<any> = futureMarket.connect(user).buy(1, fromNumberToInt128(1), 0);
            await expect(notStartedCall).to.be.revertedWith("Market not started");
            const notEndedCall: Promise<any> = futureMarket.connect(marketOperator).reportResult(futureMarketId, 1);
            await expect(notEndedCall).to.be.revertedWith("Market not ended");

            // Already ended
            const endedMarketId: number = 9;
            await master.connect(marketOperator).createMarket(
                {...marketData, startTimestamp: 0, endTimestamp: nowTimestamp - 1}, marketConfig
            );
            const endedMarket = await ethers.getContractAt(
                "PrecogMarketV8", (await master.markets(endedMarketId))[7]
            );
            await expect(endedMarket.connect(user).buy(1, fromNumberToInt128(1), 0)).to.be.revertedWith("Market ended");

            // Sells disabled (sell fee factor = 0)
            await master.connect(admin).ownedTokenMint(preAddress, user.address, ethers.parseEther("10"));
            const zeroFeeMarketId: number = 10;
            await master.connect(marketOperator).createMarket(marketData, {...marketConfig, sellFeeFactor: 0});
            const zeroFeeMarket = await ethers.getContractAt(
                "PrecogMarketV8", (await master.markets(zeroFeeMarketId))[7]
            );
            await pre.connect(user).approve(await zeroFeeMarket.getAddress(), ethers.parseEther("10"));
            await zeroFeeMarket.connect(user).buy(1, fromNumberToInt128(1), 0);
            const marketSellsDisabledCall: Promise<any> = zeroFeeMarket.connect(user).sell(1, fromNumberToInt128(1), 0);
            await expect(marketSellsDisabledCall).to.be.revertedWith("Market sells disabled");

            // Reporting guards on the open market
            await expect(openMarket.connect(marketOperator).reportResult(99, 1)).to.be.revertedWith("Invalid market");
            const invalidOutcomeCall: Promise<any> = openMarket.connect(marketOperator).reportResult(openMarketId, 0);
            await expect(invalidOutcomeCall).to.be.revertedWith("Invalid outcome");
            await expect(openMarket.connect(user).reportResult(openMarketId, 1)).to.be.revertedWith("Only oracle");
            await openMarket.connect(marketOperator).reportResult(openMarketId, 1);
            const alreadyClosedCall: Promise<any> = openMarket.connect(marketOperator).reportResult(openMarketId, 1);
            await expect(alreadyClosedCall).to.be.revertedWith("Market already closed");
            const buyClosedCall: Promise<any> = openMarket.connect(user).buy(1, fromNumberToInt128(1), 0);
            await expect(buyClosedCall).to.be.revertedWith("Market already closed");

            // Restore the master config used by the remaining describes
            await master.connect(admin).setMarketMinOverround(200);
            await master.connect(admin).setMarketMinSellFeeFactor(20);
        })

        it("| Market ownership, dates, fees and rescue are properly guarded", async function () {
            if (detailsEnabled) console.log("");

            const funding: bigint = ethers.parseEther("1000");
            const nowTimestamp: number = await getCurrentBlockTimestamp();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: "Valid market", resolutionCriteria: "Valid criteria", imageURL: "", category: "",
                outcomes: "YES,NO", creator: marketOperator.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: preAddress,
            };
            const marketConfig = {
                oracle: marketOperator.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 100_000, collateralFunding: funding, collateralFunder: marketOperator.address,
            };

            const marketId: number = 11;
            await master.connect(marketOperator).createMarket(marketData, marketConfig);
            const marketInfo: any[] = await master.markets(marketId);
            const market = await ethers.getContractAt("PrecogMarketV8", marketInfo[7]);

            // Collateral is not withdrawable until the market is closed
            expect(await market.getWithdrawableCollateral()).to.equal(0n);

            await expect(market.connect(user).updateOracle(user.address)).to.be.revertedWith("Only owner");
            await expect(market.connect(user).enableDatesUpdate(marketId)).to.be.revertedWith("Only oracle");

            // The market enforces the sell fee cap even when called through the master
            const invalidNewFactorCall: Promise<any> = master.connect(admin).updateMarket(
                marketId, "", "", "", "", "", emptyAddress, 0, 0, emptyAddress, 100_001
            );
            await expect(invalidNewFactorCall).to.be.revertedWith("Invalid new factor");

            const invalidNewOwnerCall: Promise<any> = master.connect(admin).marketTransferOwnership(
                marketId, emptyAddress
            );
            await expect(invalidNewOwnerCall).to.be.revertedWith("Invalid new owner");

            // Collateral can't be rescued before the market is closed
            const marketNotClosedCall: Promise<any> = master.connect(admin).marketWithdraw(marketId, preAddress);
            await expect(marketNotClosedCall).to.be.revertedWith("Market not closed");

            // Dates must be enabled and respect start <= end
            const secondMarketId: number = 12;
            await master.connect(marketOperator).createMarket(
                {...marketData, startTimestamp: nowTimestamp, endTimestamp: nowTimestamp + 300}, marketConfig
            );
            const dateUpdatesDisabledCall: Promise<any> = master.connect(admin).updateMarket(
                secondMarketId, "", "", "", "", "", emptyAddress, nowTimestamp + 10, nowTimestamp + 20, emptyAddress, -1
            );
            await expect(dateUpdatesDisabledCall).to.be.revertedWith("Date updates disabled");

            await market.connect(marketOperator).enableDatesUpdate(marketId);
            const dateUpdatesAlreadyEnabledCall: Promise<any> = market.connect(marketOperator).enableDatesUpdate(
                marketId
            );
            await expect(dateUpdatesAlreadyEnabledCall).to.be.revertedWith("Date updates already enabled");

            const secondMarket = await ethers.getContractAt(
                "PrecogMarketV8", (await master.markets(secondMarketId))[7]
            );
            await secondMarket.connect(marketOperator).enableDatesUpdate(secondMarketId);
            const invalidNewDatesCall: Promise<any> = master.connect(admin).updateMarket(
                secondMarketId, "", "", "", "", "", emptyAddress, nowTimestamp + 300, nowTimestamp + 100,
                emptyAddress, -1
            );
            await expect(invalidNewDatesCall).to.be.revertedWith("Invalid new dates");
        })
    })

    describe("Market functions (with DAI)", function () {
        it("| Only market operator accounts can create a market with DAI", async function () {
            // Approve PrecogMaster to use MarketOperator DAIs
            await dai.connect(marketOperator).approve(
                await master.getAddress(),
                await dai.balanceOf(marketOperator.address)
            );

            if (detailsEnabled) console.log("");
            const question: string = 'Initial DAI market';
            const resolutionCriteria: string = 'Initial description';
            const imageURL: string = 'https://ipfs.io/ipfs/test123';
            const category: string = 'CRYPTO';
            const outcomes: string[] = ['YES', 'NO', 'UNFINISHED'];
            const startTimestamp: number = await getCurrentBlockTimestamp();
            const endTimestamp: number = startTimestamp + 300;  // 5 min market
            const funding: bigint = ethers.parseEther('1000');
            const overround: number = 300;  // 300 bps or 3% (aka market margin and max loss)
            const creator: string = admin.address;
            const collateralToken: string = await dai.getAddress();
            const collateralFunder: string = marketOperator.address;
            const marketOracle: string = admin.address;
            const marketSellFeeFactor: number = 20; // 0.05 -> 5% (sellFee=1/sellFeeFactor)

            // Initialize local market to verify solidity calculations
            const alpha = (overround / 10000) / (outcomes.length * Math.log(outcomes.length));
            const sellFee = 1 / marketSellFeeFactor;
            localMarket = new LSLMSR(outcomes, alpha, 1000, sellFee);

            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: question, resolutionCriteria: resolutionCriteria, imageURL: imageURL, category: category,
                outcomes: outcomes.join(','), creator: creator, operator: emptyAddress, market: emptyAddress,
                startTimestamp: startTimestamp, endTimestamp: endTimestamp, collateral: collateralToken,
            };
            const marketConfig = {
                oracle: marketOracle, totalOutcomes: outcomes.length, liquidity: funding, overround: overround,
                sellFeeFactor: marketSellFeeFactor, collateralFunding: funding, collateralFunder: collateralFunder
            };
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            const createdMarkets: bigint = await master.createdMarkets();
            const createdMarketId = Number(createdMarkets) - 1;
            const createdMarket: any[] = await master.markets(createdMarketId);
            const marketQuestion = createdMarket[0];
            const marketCriteria = createdMarket[1];
            const marketImageURL = createdMarket[2];
            const marketCategory = createdMarket[3];
            const marketOutcomes = createdMarket[4];
            const marketCreatorAddress = createdMarket[5];
            const marketOperatorAddress = createdMarket[6];
            const marketAddress = createdMarket[7];
            const marketStart = createdMarket[8];
            const marketEnd = createdMarket[9];
            const marketCollateralTokenAddress = createdMarket[10];

            const createdMarketCollateralInfo = await master.marketCollateralInfo(createdMarketId);
            const marketCollateralAddress = createdMarketCollateralInfo[0];
            const marketCollateralName = createdMarketCollateralInfo[1];
            const marketCollateralSymbol = createdMarketCollateralInfo[2];
            const marketCollateralDecimals = createdMarketCollateralInfo[3];

            // Get Buy and Sell prices indexed by outcome (outcome index zero is not valid)
            const createdMarketPrices = await master.marketPrices(createdMarketId);

            if (detailsEnabled) {
                console.log(`\t| Market Address: ${marketAddress}`);
                console.log(`\t| Market -> question: ${marketQuestion}, creator: ${marketCreatorAddress}`);
                console.log(`\t| Start: ${marketStart}, End: ${marketEnd}`);
                console.log(`\t| Collateral Address: ${marketCollateralAddress}`);
                console.log(`\t| Collateral -> name: ${marketCollateralName}, decimals: ${marketCollateralDecimals}`);
            }

            expect(createdMarkets).to.equal(14);
            expect(marketQuestion).to.equal(question);
            expect(marketCriteria).to.equal(resolutionCriteria);
            expect(marketImageURL).to.equal(imageURL);
            expect(marketCategory).to.equal(category);
            expect(marketOutcomes).to.equal(outcomes.join(','));
            expect(marketCreatorAddress).to.equal(creator);
            expect(marketOperatorAddress).to.equal(marketOperator.address);
            expect(marketCollateralTokenAddress).to.equal(collateralToken);
            expect(marketStart).to.equal(startTimestamp);
            expect(marketEnd).to.equal(endTimestamp);
            expect(marketCollateralAddress).to.equal(collateralToken);
            expect(marketCollateralSymbol).to.equal(await dai.symbol());

            // Verify initial prices against local calculations
            const localPrices = localMarket.prices();
            const tolerance = 0.000000001;
            const buyPrices = createdMarketPrices[0];
            for (let i = 1; i < buyPrices.length; i++) {
                const outcomePrice = Number(ethers.formatEther(buyPrices[1]));
                const localOutcomePrice = localPrices[Object.keys(localPrices)[i - 1]];
                expect(outcomePrice).to.closeTo(localOutcomePrice, tolerance);
            }
            // Non-operator accounts can't create markets
            const notOperatorCreateCall: Promise<any> = master.connect(user).createMarket(marketData, marketConfig);
            await expect(notOperatorCreateCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Market buys require collateral allowance", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 13;
            const sharesAmount: bigint = fromNumberToInt128(1);
            const maxAmountIn: bigint = ethers.parseEther("10");

            // The user holds DAI but has no allowance for the master
            await dai.connect(user).approve(await master.getAddress(), 0);
            const buyCall: Promise<any> = master.connect(user).marketBuy(
                marketId, 1, sharesAmount, maxAmountIn
            );
            await expect(buyCall).to.be.revertedWith("ERC20: transfer amount exceeds allowance");
        })

        it("| Accounts can BUY shares with DAI on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 1;
            const marketId: number = 13;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);
            const masterAddress: string = await master.getAddress();

            // Get fast buy prices
            const prices: bigint[][] = await master.marketPrices(marketId);  // prices helper
            const buyPrices = prices[0].map(value => Number(ethers.formatEther(value)));

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = fromInt128toNumber(buyPriceInt128);
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseEther(maxTokenIn.toString());

            // A max amount under the real cost is rejected (fund the master to reach the guard)
            await dai.connect(admin).mint(masterAddress, ethers.parseEther("100"));
            await dai.connect(user).approve(masterAddress, 1);
            const buyCostTooHighCall: Promise<any> = master.connect(user).marketBuy(
                marketId, outcome, sharesAmount, 1
            );
            await expect(buyCostTooHighCall).to.be.revertedWith("Buy cost too high");

            // Give allowance of DAI to PrecogMaster
            await dai.connect(user).approve(masterAddress, maxAmountIn);

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await dai.balanceOf(user.address);
            const allowanceBefore: bigint = await dai.allowance(user.address, masterAddress);
            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn} DAI`);
                console.log(`\t| Allowance to Master (before): ${ethers.formatEther(allowanceBefore)} DAI`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare}, buyCost: ${buyCost} DAI`);
            }

            // Send BUY call as a random user
            await master.connect(user).marketBuy(marketId, outcome, sharesAmount, maxAmountIn);

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await dai.balanceOf(user.address);
            const allowanceAfter: bigint = await dai.allowance(user.address, masterAddress);
            const preTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatEther(preTokenCost / BigInt(shares));
            const tokenCost: string = ethers.formatEther(preTokenCost);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} DAI`);
                console.log(`\t| Fast Buy Price: ${buyPrices[outcome]} DAI`);
                console.log(`\t| Allowance to Master (after): ${ethers.formatEther(allowanceAfter)} DAI`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(Number(tokenCost)).be.lessThanOrEqual(buyCost);
            expect(totalBuys).be.equal(1);
            expect(totalShares).be.equal(3001);
            expect(allowanceAfter).be.equal(0);
        })

        it("| Accounts can SELL shares on a market with DAI", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 1;
            const marketId: number = 13;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get fast sell prices
            const prices: bigint[][] = await master.marketPrices(marketId);  // prices helper
            const sellPrices = prices[1].map(value => Number(ethers.formatEther(value)));

            // Get the current market price and calculate min token return
            const sellPriceInt128: bigint = await master.marketSellPrice(marketId, outcome, sharesAmount);
            const sellReturn: number = fromInt128toNumber(sellPriceInt128);
            const minTokenOut: number = sellReturn * 0.999  // Add 0.1% of slippage
            const minAmountOut: bigint = ethers.parseEther(minTokenOut.toString());

            // Calculate expected returns (to be compared after)
            const returnPerShare: number = sellReturn / shares;
            const balanceBefore: bigint = await dai.balanceOf(user.address);
            if (detailsEnabled) {
                console.log(`\t| Selling: outcome=${outcome}, amount=${shares}, minOut=${minTokenOut} DAI`);
                console.log(`\t| Expected -> sellPrice: ${returnPerShare}, sellReturn: ${sellReturn} DAI`);
            }

            // Send SELL call as a random user
            await master.connect(user).marketSell(marketId, outcome, sharesAmount, minAmountOut);

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.sell(localOutcome, shares);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await dai.balanceOf(user.address);
            const daiTokenReturn: bigint = balanceAfter - balanceBefore;
            const costPerShare: string = ethers.formatEther(daiTokenReturn / BigInt(shares));
            const tokenReturn: string = ethers.formatEther(daiTokenReturn);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> sellPrice: ${costPerShare}, sellReturn: ${tokenReturn} DAI`);
                console.log(`\t| Fast Sell Price: ${sellPrices[outcome]} DAI`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(Number(tokenReturn)).be.greaterThanOrEqual(sellReturn);
            expect(totalSells).be.equal(1);
            expect(totalShares).be.equal(3000);
        })

        it("| Verify DAI max-loss calculations on a market", async function () {
            // To reach theoretical max loss on the chain, we simulate the worst scenario (an obvious market)
            if (detailsEnabled) console.log("");
            const outcome: number = 1;
            const marketId: number = 13;
            const targetPrice = 1.0;

            // Calculate the number of shares to be bought to reach close to 1 (marginal share price)
            const firstOutcome = localMarket.outcomes[outcome - 1];
            const maxShares = Math.ceil(localMarket.maxSharesFromPrice(firstOutcome, targetPrice));

            // Get the current market price and calculate max token in
            const maxSharesAmount: bigint = fromNumberToInt128(maxShares);
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, maxSharesAmount);
            const buyCost: number = fromInt128toNumber(buyPriceInt128);
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseEther(maxTokenIn.toString());

            // Mint needed DAI to user address
            await dai.mint(user.address, maxAmountIn);

            // Give allowance of DAI to PrecogMaster
            const masterAddress: string = await master.getAddress();
            await dai.connect(user).approve(masterAddress, maxAmountIn);

            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress = marketInfo[7];
            const marketCollateralBefore: bigint = await dai.balanceOf(marketAddress);
            const sharesInfoBefore: any[] = await master.marketSharesInfo(marketId);
            const sharesBalancesBefore: any[] = sharesInfoBefore[1].map((value: bigint) => fromInt128toNumber(value));

            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${maxShares}, maxIn=${maxTokenIn} DAI`);
                console.log(`\t| Expected buy cost: ${buyCost} DAI`);
                console.log(`\t| Market (before max buy):`);
                console.log(`\t|   Shares Balances: ${sharesBalancesBefore}`);
                console.log(`\t|   Collateral: ${ethers.formatEther(marketCollateralBefore)} DAI`);
            }

            // Send BUY call as a random user
            await master.connect(user).marketBuy(marketId, outcome, maxSharesAmount, maxAmountIn);
            if (detailsEnabled) {
                console.log(`\t| > Max buy executed!`);
            }

            // Get market state after the trade
            const sharesInfoAfter: any[] = await master.marketSharesInfo(marketId);
            const sharesBalancesAfter: any[] = sharesInfoAfter[1].map((value: bigint) => fromInt128toNumber(value));
            const collateralAfter: bigint = await dai.balanceOf(marketAddress);
            const marketCollateralAfter: number = Number(ethers.formatEther(collateralAfter));
            const marketMaxPayout: number = sharesBalancesAfter[outcome];
            const marketMaxLoss = Math.abs(marketCollateralAfter - marketMaxPayout);

            if (detailsEnabled) {
                console.log(`\t| Market (after max buy):`);
                console.log(`\t|   Shares Balances: ${sharesBalancesAfter}`);
                console.log(`\t|   Collateral: ${marketCollateralAfter} DAI`);
                console.log(`\t|   Outcome Max Payout: ${marketMaxPayout} DAI`);
                console.log(`\t|   Max Loss: ${marketMaxLoss} DAI`);
            }

            // Register the trade on the local market
            localMarket.buy(firstOutcome, maxShares);

            const maxLoss = localMarket.maxLoss();
            const collectedFees = localMarket.collectedFees;
            const balances = localMarket.getBalances();
            if (detailsEnabled) {
                console.log(`\t| Theoretical local market:`);
                console.log(`\t|   Balances: ${Object.values(balances)}`);
                console.log(`\t|   Max Loss: ${maxLoss} DAI, Collected Fees: ${collectedFees}`);
                console.log(`\t|   Max Loss (with fees): ${maxLoss - collectedFees} DAI`);
            }

            // Calculate empirical delta against on chain market
            const tolerance: number = 0.0000000001;
            expect(marketMaxLoss).to.be.closeTo(maxLoss - collectedFees, tolerance);
        })

        it("| Only the registered oracle can report results on the DAI market", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 13;
            const resultOutcome: number = 1;

            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];
            const startTimestamp: bigint = marketInfo[8];
            const endTimestamp: bigint = marketInfo[9];

            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
            const oracle: string = await createdMarket.oracle();

            const initialMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const initialResult: bigint = initialMarketResultInfo[0];
            const initialCloseTimestamp: bigint = initialMarketResultInfo[1];
            const initialReporter: string = initialMarketResultInfo[2];

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}`);
                console.log(`\t| Created Market: ${await createdMarket.getAddress()}`);
                console.log(`\t| Oracle: ${oracle}`);
                console.log(`\t| StartTimestamp: ${startTimestamp}, EndTimestamp=${endTimestamp}`);
                console.log(`\t| Initial -> CloseTimestamp: ${initialCloseTimestamp}, Result=${initialResult}`);
            }

            // Move local chain next block timestamp to be higher than endTimestamp of the market
            await ethers.provider.send("evm_setNextBlockTimestamp", [Number(endTimestamp) + 1]);

            // A random account can't report the result (checked first)
            const reportTx = createdMarket.connect(user).reportResult(marketId, resultOutcome);
            await expect(reportTx).to.be.revertedWith("Only oracle");

            // Report the result with the market's registered oracle
            await createdMarket.connect(admin).reportResult(marketId, resultOutcome);

            // Get final result information
            const finalMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const finalResult: bigint = finalMarketResultInfo[0];
            const finalCloseTimestamp: bigint = finalMarketResultInfo[1];
            const finalReporter: string = finalMarketResultInfo[2];

            if (detailsEnabled) {
                console.log(`\t|   Final -> CloseTimestamp: ${finalCloseTimestamp}, Result=${finalResult}`);
                console.log(`\t| Reporter: ${finalReporter}`);
            }

            expect(initialResult).be.equal(0);
            expect(initialCloseTimestamp).be.equal(0);
            expect(initialReporter).be.equal(oracle);
            expect(finalResult).be.equal(resultOutcome);
            expect(finalCloseTimestamp).be.greaterThan(endTimestamp);
            expect(finalReporter).be.equal(oracle);
        })

        it("| Only the market operator can withdraw all collateral from the DAI market", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 13;

            // Get all market needed info from chain
            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];

            const marketsConfigs: any[] = await master.getMarketsConfigs();
            const protocolFeeFactor: bigint = marketsConfigs[3];

            const marketSetupInfo: any[] = await master.marketSetupInfo(marketId);
            const initialShares: number = fromInt128toNumber(marketSetupInfo[0]);

            const marketResultInfo: any[] = await master.marketResultInfo(marketId);
            const result: number = Number(marketResultInfo[0]);
            const closeTimestamp: bigint = marketResultInfo[1];

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const sharesBalances: any[] = marketSharesInfo[1].map((value: bigint) => fromInt128toNumber(value));
            const redeemableShares = sharesBalances[result] - initialShares;

            // Get collateral balance of the market instance and operator
            const initialMarketCollateral: bigint = await dai.balanceOf(marketAddress);
            const initialOperatorCollateral: bigint = await dai.balanceOf(marketOperator.address);

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}, Address: ${marketAddress}, Fee Factor: ${protocolFeeFactor}`);
                console.log(`\t| Reported Result: ${result} (closed: ${closeTimestamp})`);
                console.log(`\t| RedeemableShares: ${redeemableShares} shares`);
                console.log(`\t| Initial -> market collateral: ${ethers.formatEther(initialMarketCollateral)} DAI`);
                console.log(`\t|          operator collateral: ${ethers.formatEther(initialOperatorCollateral)} DAI`);
            }

            // Send call to get all available collateral of the market (from the market operator account)
            await master.connect(marketOperator).withdrawMarketCollateral(marketId);

            const finalMarketCollateral: bigint = await dai.balanceOf(marketAddress);
            const finalOperatorCollateral: bigint = await dai.balanceOf(marketOperator.address);
            const withdrawnCollateral = finalOperatorCollateral - initialOperatorCollateral;

            if (detailsEnabled) {
                console.log(`\t| final -> market collateral: ${ethers.formatEther(finalMarketCollateral)} DAI`);
                console.log(`\t|        operator collateral: ${ethers.formatEther(finalOperatorCollateral)} DAI`);
                console.log(`\t| Withdrawn Collateral: ${ethers.formatEther(withdrawnCollateral)} DAI`);
            }

            expect(finalMarketCollateral).to.equal(ethers.parseEther(`${redeemableShares}`));
            expect(withdrawnCollateral).to.equal(initialMarketCollateral - finalMarketCollateral);
            // Non-operator accounts can't withdraw market collateral
            const notOperatorWithdrawCall: Promise<any> = master.connect(user).withdrawMarketCollateral(marketId);
            await expect(notOperatorWithdrawCall).to.be.revertedWith("Only Market Operator");

            // A second withdrawal has nothing left to withdraw
            const secondWithdrawAmount: bigint = await master.connect(marketOperator)
                .withdrawMarketCollateral.staticCall(marketId);
            expect(secondWithdrawAmount).to.equal(0n);
            const operatorBalanceBeforeSecond: bigint = await dai.balanceOf(marketOperator.address);
            await master.connect(marketOperator).withdrawMarketCollateral(marketId);
            expect(await dai.balanceOf(marketOperator.address)).to.equal(operatorBalanceBeforeSecond);
            // A global market operator that isn't this market's operator can't withdraw
            await master.connect(admin).addMarketOperator(user.address);
            const notMarketOperatorCall: Promise<any> = master.connect(user).withdrawMarketCollateral(marketId);
            await expect(notMarketOperatorCall).to.be.revertedWith("Not allowed operator");
            await master.connect(admin).removeMarketOperator(user.address);
        })

        it("| All winning shares can be redeemed ok on the DAI market (after collateral withdraw)", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 13;

            // Get all market needed info from chain
            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];

            const marketSetupInfo: any[] = await master.marketSetupInfo(marketId);
            const sharesMintedOnCreation: number = fromInt128toNumber(marketSetupInfo[0]);

            const marketResultInfo: any[] = await master.marketResultInfo(marketId);
            const result: number = Number(marketResultInfo[0]);

            const initialMarketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const sharesBalances: any[] = initialMarketSharesInfo[1].map((value: bigint) => fromInt128toNumber(value));
            const redeemableShares: number = sharesBalances[result] - sharesMintedOnCreation;
            const initialRedeemedShares: number = fromInt128toNumber(initialMarketSharesInfo[2])

            const initialMarketCollateral: bigint = await dai.balanceOf(marketAddress);

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}, Address: ${marketAddress}`);
                console.log(`\t| Reported Result: ${result}, Total Redeemable Shares: ${redeemableShares} shares`);
                console.log(`\t| Initial -> market collateral: ${ethers.formatEther(initialMarketCollateral)} DAI`);
                console.log(`\t|            redeemed Shares: ${initialRedeemedShares} shares`);
            }

            // Send REDEEM batch for accounts (should not revert no mather individual account state)
            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
            const accounts: string[] = [user.address, caller.address, marketOperator.address];
            await createdMarket.connect(admin).redeemBatch(accounts);

            // Get market info after all users had redeemed
            const finalMarketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const finalRedeemedShares: number = fromInt128toNumber(finalMarketSharesInfo[2])
            const finalMarketCollateral: bigint = await dai.balanceOf(marketAddress);

            if (detailsEnabled) {
                console.log(`\t| Final -> market collateral: ${ethers.formatEther(finalMarketCollateral)} DAI`);
                console.log(`\t|            redeemed Shares: ${finalRedeemedShares} shares`);
            }

            expect(finalRedeemedShares).to.equal(redeemableShares);
            expect(finalMarketCollateral).to.equal(0);
        })
    })

    describe("Virtual Liquidity Market functions (with USDC)", function () {
        it("| Only market operator accounts can create a virtual liquidity market with USDC", async function () {
            // Set protocol fee for all next markets to 5% (protocolFee = 1/protocolFactor)
            await master.connect(admin).setProtocolFeeFactor(20);

            // Approve PrecogMaster to use MarketOperator USDCs
            await usdc.connect(marketOperator).approve(
                await master.getAddress(),
                await usdc.balanceOf(marketOperator.address)
            );

            if (detailsEnabled) console.log("");
            const question: string = 'Initial USDC market';
            const resolutionCriteria: string = 'Initial description';
            const imageURL: string = 'https://ipfs.io/ipfs/test123';
            const category: string = 'CRYPTO';
            const outcomes: string[] = ['YES', 'NO', 'UNFINISHED'];
            const startTimestamp: number = await getCurrentBlockTimestamp();
            const endTimestamp: number = startTimestamp + 300;  // 5 min market
            const fundingUnits: number = 1000;
            const funding: bigint = ethers.parseUnits(`${fundingUnits}`, 6);
            const overround: number = 500;  // 500 bps or 5% (aka market margin and max loss)
            const creator: string = admin.address;
            const collateralToken: string = await usdc.getAddress();
            const collateralFunder: string = marketOperator.address;
            const marketOracle: string = admin.address;
            const marketSellFeeFactor: number = 20; // 0.05 -> 5% (sellFee=1/sellFeeFactor)
            const virtualLiquidityUnits: number = fundingUnits / (overround / 10_000);
            const virtualLiquidity: bigint = ethers.parseUnits(virtualLiquidityUnits.toFixed(6), 6);

            if (detailsEnabled) {
                console.log(`\t| Funding -> ${fundingUnits} USDC, Liquidity: ${virtualLiquidityUnits.toFixed(2)}`);
            }

            // Initialize local market to verify solidity calculations
            const alpha = (overround / 10000) / (outcomes.length * Math.log(outcomes.length));
            const sellFee = 1 / marketSellFeeFactor;
            localMarket = new LSLMSR(outcomes, alpha, virtualLiquidityUnits, sellFee);

            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const marketData = {
                question: question, resolutionCriteria: resolutionCriteria, imageURL: imageURL, category: category,
                outcomes: outcomes.join(','), creator: creator, operator: emptyAddress, market: emptyAddress,
                startTimestamp: startTimestamp, endTimestamp: endTimestamp, collateral: collateralToken,
            };
            const marketConfig = {
                oracle: marketOracle, totalOutcomes: outcomes.length, liquidity: virtualLiquidity,
                overround: overround,
                sellFeeFactor: marketSellFeeFactor, collateralFunding: funding, collateralFunder: collateralFunder
            };
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            const createdMarkets: bigint = await master.createdMarkets();
            const createdMarketId = Number(createdMarkets) - 1;
            const createdMarket: any[] = await master.markets(createdMarketId);
            const marketQuestion = createdMarket[0];
            const marketCriteria = createdMarket[1];
            const marketImageURL = createdMarket[2];
            const marketCategory = createdMarket[3];
            const marketOutcomes = createdMarket[4];
            const marketCreatorAddress = createdMarket[5];
            const marketOperatorAddress = createdMarket[6];
            const marketAddress = createdMarket[7];
            const marketStart = createdMarket[8];
            const marketEnd = createdMarket[9];
            const marketCollateralTokenAddress = createdMarket[10];

            const createdMarketCollateralInfo = await master.marketCollateralInfo(createdMarketId);
            const marketCollateralAddress = createdMarketCollateralInfo[0];
            const marketCollateralName = createdMarketCollateralInfo[1];
            const marketCollateralSymbol = createdMarketCollateralInfo[2];
            const marketCollateralDecimals = createdMarketCollateralInfo[3];

            // Get Buy and Sell prices indexed by outcome (outcome index zero is not valid)
            const createdMarketPrices = await master.marketPrices(createdMarketId);

            if (detailsEnabled) {
                console.log(`\t| Market Address: ${marketAddress}`);
                console.log(`\t| Market -> question: ${marketQuestion}, creator: ${marketCreatorAddress}`);
                console.log(`\t| Start: ${marketStart}, End: ${marketEnd}`);
                console.log(`\t| Collateral Address: ${marketCollateralAddress}`);
                console.log(`\t| Collateral -> name: ${marketCollateralName}, decimals: ${marketCollateralDecimals}`);
                console.log(`\t| Funding -> ${funding}, Liquidity: ${virtualLiquidity}`);
            }

            expect(createdMarkets).to.equal(15);
            expect(marketQuestion).to.equal(question);
            expect(marketCriteria).to.equal(resolutionCriteria);
            expect(marketImageURL).to.equal(imageURL);
            expect(marketCategory).to.equal(category);
            expect(marketOutcomes).to.equal(outcomes.join(','));
            expect(marketCreatorAddress).to.equal(creator);
            expect(marketOperatorAddress).to.equal(marketOperator.address);
            expect(marketCollateralTokenAddress).to.equal(collateralToken);
            expect(marketStart).to.equal(startTimestamp);
            expect(marketEnd).to.equal(endTimestamp);
            expect(marketCollateralAddress).to.equal(collateralToken);
            expect(marketCollateralSymbol).to.equal(await usdc.symbol());

            // Verify initial prices against local calculations
            const localPrices = localMarket.prices();
            const tolerance = 0.000001;
            const buyPrices = createdMarketPrices[0];
            for (let i = 1; i < buyPrices.length; i++) {
                const outcomePrice = Number(ethers.formatUnits(buyPrices[1], 6));
                const localOutcomePrice = localPrices[Object.keys(localPrices)[i - 1]];
                expect(outcomePrice).to.closeTo(localOutcomePrice, tolerance);
                // const priceDelta = Math.abs(outcomePrice - localOutcomePrice);
                // expect(priceDelta).be.lessThanOrEqual(tolerance);
            }
            // Non-operator accounts can't create markets
            const notOperatorCreateCall: Promise<any> = master.connect(user).createMarket(marketData, marketConfig);
            await expect(notOperatorCreateCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Accounts can BUY shares with USDC on a market", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 1;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);
            const masterAddress: string = await master.getAddress();

            // Get fast buy prices
            const prices: bigint[][] = await master.marketPrices(marketId);  // prices helper
            const buyPrices = prices[0].map(value => Number(ethers.formatUnits(value, 6)));

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = Number(fromInt128toNumber(buyPriceInt128).toFixed(6));
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseUnits(maxTokenIn.toFixed(6), 6);

            // Get market shares info before the trade
            const marketSharesInfoBefore: any[] = await master.marketSharesInfo(marketId);
            const totalSharesBefore: number = fromInt128toNumber(marketSharesInfoBefore[0]);

            // Give allowance of USDC to PrecogMaster
            await usdc.connect(user).approve(masterAddress, maxAmountIn);

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await usdc.balanceOf(user.address);
            const allowanceBefore: bigint = await usdc.allowance(user.address, masterAddress);
            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn.toFixed(6)} USDC`);
                console.log(`\t| Allowance to Master (before): ${ethers.formatUnits(allowanceBefore, 6)} USDC`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare}, buyCost: ${buyCost} USDC`);
            }

            // Use the exact cost as the cap, so the master has nothing to refund
            const exactMaxAmountIn: bigint = await master.connect(user).marketBuy.staticCall(
                marketId, outcome, sharesAmount, maxAmountIn
            );
            await usdc.connect(user).approve(masterAddress, exactMaxAmountIn);
            await master.connect(user).marketBuy(marketId, outcome, sharesAmount, exactMaxAmountIn);
            const balanceAfterExactBuy: bigint = await usdc.balanceOf(user.address);
            expect(balanceBefore - balanceAfterExactBuy).be.equal(exactMaxAmountIn);

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await usdc.balanceOf(user.address);
            const allowanceAfter: bigint = await usdc.allowance(user.address, masterAddress);
            const preTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatUnits(preTokenCost / BigInt(shares), 6);
            const tokenCost: string = ethers.formatUnits(preTokenCost, 6);

            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} USDC`);
                console.log(`\t| Fast Buy Price: ${buyPrices[outcome]} USDC`);
                console.log(`\t| Allowance to Master (after): ${ethers.formatUnits(allowanceAfter, 6)} USDC`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(Number(tokenCost)).be.lessThanOrEqual(buyCost);
            expect(totalBuys).be.equal(shares);
            expect(totalShares).be.equal(totalSharesBefore + shares);
            expect(allowanceAfter).be.equal(0);
        })

        it("| Accounts can SELL shares on a market with USDC", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 1;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get fast sell prices
            const prices: bigint[][] = await master.marketPrices(marketId);  // prices helper
            const sellPrices = prices[1].map(value => Number(ethers.formatUnits(value, 6)));

            // Get the current market price and calculate min token return
            const sellPriceInt128: bigint = await master.marketSellPrice(marketId, outcome, sharesAmount);
            const sellReturn: number = Number(fromInt128toNumber(sellPriceInt128).toFixed(6));
            const minTokenOut: number = sellReturn * 0.999  // Add 0.1% of slippage
            const minAmountOut: bigint = ethers.parseUnits(minTokenOut.toFixed(6), 6);

            // Get market shares info before the trade
            const marketSharesInfoBefore: any[] = await master.marketSharesInfo(marketId);
            const totalSharesBefore: number = fromInt128toNumber(marketSharesInfoBefore[0]);

            // Calculate expected returns (to be compared after)
            const returnPerShare: number = sellReturn / shares;
            const balanceBefore: bigint = await usdc.balanceOf(user.address);
            if (detailsEnabled) {
                console.log(`\t| Selling: outcome=${outcome}, amount=${shares}, minOut=${minTokenOut} USDC`);
                console.log(`\t| Expected -> sellPrice: ${returnPerShare}, sellReturn: ${sellReturn} USDC`);
            }

            // Send SELL call as a random user
            await master.connect(user).marketSell(marketId, outcome, sharesAmount, minAmountOut);

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.sell(localOutcome, shares);

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const totalShares: number = fromInt128toNumber(marketSharesInfo[0]);
            const totalBuys: number = marketSharesInfo[4];
            const totalSells: number = marketSharesInfo[5];
            const balanceAfter: bigint = await usdc.balanceOf(user.address);
            const preTokenReturn: bigint = balanceAfter - balanceBefore;
            const costPerShare: string = ethers.formatUnits(preTokenReturn / BigInt(shares), 6);
            const tokenReturn: string = ethers.formatUnits(preTokenReturn, 6);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> sellPrice: ${costPerShare}, sellReturn: ${tokenReturn} USDC`);
                console.log(`\t| Fast Sell Price: ${sellPrices[outcome]} USDC`);
                console.log(`\t| Market -> TotalShares: ${totalShares}, Sells: ${totalSells}, Buys: ${totalBuys}`);
            }

            expect(Number(tokenReturn)).be.greaterThanOrEqual(sellReturn);
            expect(totalSells).be.equal(shares);
            expect(totalShares).be.equal(totalSharesBefore - shares);
        })

        it("| Accounts can BUY shares with USDC with Permit [EIP-2612]", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = Number(fromInt128toNumber(buyPriceInt128).toFixed(6));
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseUnits(maxTokenIn.toFixed(6), 6);

            const marketData = await master.markets(marketId);
            const marketAddress = marketData[7];

            // Sign permit [EIP-2612] approval to the market and get `v`, `r`, `s` values
            const chainId = 31337;
            const tokenName = await usdc.name();
            const tokenAddress = await usdc.getAddress();
            const userAddress = user.address;
            const nonce = await usdc.nonces(userAddress);
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: tokenName, version: "1", chainId: chainId, verifyingContract: tokenAddress};
            const types = {
                Permit: [
                    {name: "owner", type: "address"},
                    {name: "spender", type: "address"},
                    {name: "value", type: "uint256"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"}
                ]
            };
            const values = {
                owner: userAddress,
                spender: marketAddress,
                value: maxAmountIn,
                nonce: nonce,
                deadline: deadline
            }
            const signature = await user.signTypedData(domain, types, values);
            const {v, r, s} = ethers.Signature.from(signature);

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await usdc.balanceOf(user.address);
            const allowanceBefore: bigint = await usdc.allowance(user.address, marketAddress);
            const userAccountInfoBefore: any[] = await master.marketAccountInfo(marketId, user.address);
            const userOutcomeSharesBefore = parseInt(ethers.formatUnits(userAccountInfoBefore[5][outcome], 6));
            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn.toFixed(6)} USDC`);
                console.log(`\t| Allowance to Market (before): ${ethers.formatUnits(allowanceBefore, 6)} USDC`);
                console.log(`\t| User shares (before): ${userOutcomeSharesBefore} shares (outcome: ${outcome})`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare.toFixed(6)}, buyCost: ${buyCost} USDC`);
            }

            // Expired and tampered permits are rejected
            const expiredPermitSignature = await user.signTypedData(domain, types, {...values, deadline: 1});
            const {v: expiredV, r: expiredR, s: expiredS} = ethers.Signature.from(expiredPermitSignature);
            const expiredPermitCall: Promise<any> = master.connect(user).marketBuyWithPermit(
                marketId, outcome, sharesAmount, maxAmountIn, 1, expiredV, expiredR, expiredS
            );
            await expect(expiredPermitCall).to.be.reverted;
            const tamperedPermitCall: Promise<any> = master.connect(user).marketBuyWithPermit(
                marketId, outcome, sharesAmount, maxAmountIn, deadline, v, r,
                "0x1111111111111111111111111111111111111111111111111111111111111111"
            );
            await expect(tamperedPermitCall).to.be.reverted;

            // Send BUY call as a random user
            await master.connect(user).marketBuyWithPermit(
                marketId, outcome, sharesAmount, maxAmountIn,
                deadline, v, r, s
            );

            // Replaying the same permit is rejected (nonce already used)
            const replayPermitCall: Promise<any> = master.connect(user).marketBuyWithPermit(
                marketId, outcome, sharesAmount, maxAmountIn, deadline, v, r, s
            );
            await expect(replayPermitCall).to.be.reverted;

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            const balanceAfter: bigint = await usdc.balanceOf(user.address);
            const allowanceAfter: bigint = await usdc.allowance(user.address, marketAddress);
            const userAccountInfoAfter: any[] = await master.marketAccountInfo(marketId, user.address);
            const userOutcomeSharesAfter = parseInt(ethers.formatUnits(userAccountInfoAfter[5][outcome], 6));
            const usdcTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatUnits(usdcTokenCost / BigInt(shares), 6);

            const tokenCost: string = ethers.formatUnits(usdcTokenCost, 6);

            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} USDC`);
                console.log(`\t| Allowance to Market (after): ${ethers.formatUnits(allowanceAfter, 6)} USDC`);
                console.log(`\t| User shares (before): ${userOutcomeSharesAfter} shares (outcome: ${outcome})`);
            }

            expect(Number(tokenCost)).be.lessThanOrEqual(buyCost);
            expect(maxAmountIn - usdcTokenCost).be.equal(allowanceAfter);
            expect(userOutcomeSharesAfter - userOutcomeSharesBefore).be.equal(shares);
        })

        it("| Accounts can BUY shares with USDC with Permit2", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = Number(fromInt128toNumber(buyPriceInt128).toFixed(6));
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseUnits(maxTokenIn.toFixed(6), 6);

            // Give allowance of USDC to Permit2
            await usdc.connect(user).approve(PERMIT2_ADDRESS, maxAmountIn);

            // Sign Permit2 transfer to the master
            const masterAddress = await master.getAddress();
            const chainId = await ethers.provider.send("eth_chainId", []);
            const tokenAddress = await usdc.getAddress();
            // Permit2 nonces are shared across test files, so continue after the ones consumed by V8
            const nonce = 3n;
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: "Permit2", chainId: chainId, verifyingContract: PERMIT2_ADDRESS};
            const types = {
                PermitTransferFrom: [
                    {name: "permitted", type: "TokenPermissions"},
                    {name: "spender", type: "address"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"},
                ],
                TokenPermissions: [
                    {name: "token", type: "address"},
                    {name: "amount", type: "uint256"}
                ]
            };
            const values = {
                permitted: {token: tokenAddress, amount: maxAmountIn},
                spender: masterAddress,
                nonce: nonce,
                deadline: deadline
            };
            const signature = await user.signTypedData(domain, types, values);

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await usdc.balanceOf(user.address);
            const allowanceBefore: bigint = await usdc.allowance(user.address, masterAddress);
            if (detailsEnabled) {
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn.toFixed(6)} USDC`);
                console.log(`\t| Allowance to Market (before): ${ethers.formatUnits(allowanceBefore, 6)} USDC`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare.toFixed(6)}, buyCost: ${buyCost} USDC`);
            }

            // Expired and tampered Permit2 signatures are rejected
            const expiredPermit2Signature = await user.signTypedData(domain, types, {...values, deadline: 1});
            const expiredPermit2Call: Promise<any> = master.connect(user).marketBuyWithPermit2(
                marketId, outcome, sharesAmount, maxAmountIn, nonce, 1, expiredPermit2Signature
            );
            await expect(expiredPermit2Call).to.be.reverted;
            const tamperedSignature: string =
                signature.slice(0, -2) + (signature.endsWith("00") ? "01" : "00");
            const tamperedPermit2Call: Promise<any> = master.connect(user).marketBuyWithPermit2(
                marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, tamperedSignature
            );
            await expect(tamperedPermit2Call).to.be.reverted;

            // Use the exact cost in the permit, so the master has nothing to refund
            const exactMaxAmountIn: bigint = await master.connect(user).marketBuyWithPermit2.staticCall(
                marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            const exactValues = {
                ...values,
                permitted: {token: tokenAddress, amount: exactMaxAmountIn}
            };
            const exactSignature: string = await user.signTypedData(domain, types, exactValues);
            await master.connect(user).marketBuyWithPermit2(
                marketId, outcome, sharesAmount, exactMaxAmountIn, nonce, deadline, exactSignature
            );
            const balanceAfterExactBuy: bigint = await usdc.balanceOf(user.address);
            expect(balanceBefore - balanceAfterExactBuy).be.equal(exactMaxAmountIn);

            // Replaying the same Permit2 signature is rejected (nonce already used)
            const replayPermit2Call: Promise<any> = master.connect(user).marketBuyWithPermit2(
                marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            await expect(replayPermit2Call).to.be.reverted;

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            const balanceAfter: bigint = await usdc.balanceOf(user.address);
            const allowanceAfter: bigint = await usdc.allowance(user.address, masterAddress);
            const usdcTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatUnits(usdcTokenCost / BigInt(shares), 6);
            const tokenCost: string = ethers.formatUnits(usdcTokenCost, 6);
            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} USDC`);
                console.log(`\t| Allowance to Market (after): ${ethers.formatUnits(allowanceAfter, 6)} USDC`);
            }

            expect(Number(tokenCost)).be.lessThanOrEqual(buyCost);
            // A max amount under the real cost is rejected
            await usdc.connect(admin).mint(user.address, ethers.parseUnits("1000", 6));
            await usdc.connect(admin).mint(await master.getAddress(), ethers.parseUnits("1000", 6));
            await usdc.connect(user).approve(PERMIT2_ADDRESS, ethers.parseUnits("1000000", 6));
            const lowMaxAmountIn: bigint = 1n;
            const lowNonce: bigint = nonce + 100n;
            const lowValues = {
                ...values,
                permitted: {token: tokenAddress, amount: lowMaxAmountIn},
                nonce: lowNonce,
                witness: {...values.witness, tokenAmount: lowMaxAmountIn}
            };
            const lowSignature: string = await user.signTypedData(domain, types, lowValues);
            const lowMaxCall: Promise<any> = master.connect(user).marketBuyWithPermit2(
                marketId, outcome, sharesAmount, lowMaxAmountIn, lowNonce, deadline, lowSignature
            );
            await expect(lowMaxCall).to.be.revertedWith("Buy cost too high");
        })

        it("| Only the market operator can BUY shares for any account with Permit2 on USDC", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);
            const account = user.address;

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = Number(fromInt128toNumber(buyPriceInt128).toFixed(6));
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseUnits(maxTokenIn.toFixed(6), 6);

            const accountInfoBefore: any[] = await master.marketAccountInfo(marketId, account);
            const accountShareBalanceBefore: number = Number(ethers.formatUnits(accountInfoBefore[5][outcome], 6))

            // Give allowance of USDC to Permit2
            await usdc.connect(user).approve(PERMIT2_ADDRESS, maxAmountIn);

            // Sign Permit2 transfer to the master
            const masterAddress = await master.getAddress();
            const chainId = await ethers.provider.send("eth_chainId", []);
            const tokenAddress = await usdc.getAddress();
            const nonce = 4n;
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: "Permit2", chainId: chainId, verifyingContract: PERMIT2_ADDRESS};
            const types = {
                PermitWitnessTransferFrom: [
                    {name: "permitted", type: "TokenPermissions"},
                    {name: "spender", type: "address"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"},
                    {name: "witness", type: "MarketTrade"},
                ],
                TokenPermissions: [
                    {name: "token", type: "address"},
                    {name: "amount", type: "uint256"}
                ],
                MarketTrade: [
                    {name: "marketId", type: "uint256"},
                    {name: "outcome", type: "uint256"},
                    {name: "sharesAmount", type: "int128"},
                    {name: "tokenAmount", type: "uint256"}
                ]
            };
            const values = {
                permitted: {token: tokenAddress, amount: maxAmountIn},
                spender: masterAddress,
                nonce: nonce,
                deadline: deadline,
                witness: {
                    marketId: marketId,
                    outcome: outcome,
                    sharesAmount: sharesAmount,
                    tokenAmount: maxAmountIn
                }
            };
            const signature = await user.signTypedData(domain, types, values);

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await usdc.balanceOf(account);
            const allowanceBefore: bigint = await usdc.allowance(account, masterAddress);
            if (detailsEnabled) {
                console.log(`\t| Account (signer): ${account}, Signature: ${(signature.length - 2) / 2} bytes`);
                console.log(`\t| Operator (sender): ${marketOperator.address}`);
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn.toFixed(6)} USDC`);
                console.log(`\t| Allowance to Market (before): ${ethers.formatUnits(allowanceBefore, 6)} USDC`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare.toFixed(6)}, buyCost: ${buyCost} USDC`);
            }

            // A global market operator that isn't this market's operator can't buy for it
            await master.addMarketOperator(user.address); // Grant the role to a roleless account for this check
            const buyForTx = master.connect(user).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, maxAmountIn,
                nonce, deadline, signature
            );
            await expect(buyForTx).to.be.revertedWith("Not allowed operator");
            await master.removeMarketOperator(user.address); // Restore the role

            // Expired and tampered Permit2 signatures are rejected
            const expiredBuyForSignature = await user.signTypedData(domain, types, {...values, deadline: 1});
            const expiredBuyForCall: Promise<any> = master.connect(marketOperator).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, maxAmountIn, nonce, 1, expiredBuyForSignature
            );
            await expect(expiredBuyForCall).to.be.reverted;
            const tamperedBuyForSignature: string =
                signature.slice(0, -2) + (signature.endsWith("00") ? "01" : "00");
            const tamperedBuyForCall: Promise<any> = master.connect(marketOperator).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, tamperedBuyForSignature
            );
            await expect(tamperedBuyForCall).to.be.reverted;

            // Use the exact cost in the permit, so the master has nothing to refund
            const exactMaxAmountIn: bigint = await master.connect(marketOperator).buyMarketSharesFor.staticCall(
                account, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            const exactValues = {
                ...values,
                permitted: {token: tokenAddress, amount: exactMaxAmountIn},
                witness: {...values.witness, tokenAmount: exactMaxAmountIn}
            };
            const exactSignature: string = await user.signTypedData(domain, types, exactValues);
            await master.connect(marketOperator).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, exactMaxAmountIn, nonce, deadline, exactSignature
            );
            const balanceAfterExactBuy: bigint = await usdc.balanceOf(account);
            expect(balanceBefore - balanceAfterExactBuy).be.equal(exactMaxAmountIn);

            // Replaying the same Permit2 signature is rejected (nonce already used)
            const replayBuyForCall: Promise<any> = master.connect(marketOperator).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            await expect(replayBuyForCall).to.be.reverted;

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            const balanceAfter: bigint = await usdc.balanceOf(account);
            const allowanceAfter: bigint = await usdc.allowance(account, masterAddress);
            const usdcTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatUnits(usdcTokenCost / BigInt(shares), 6);
            const tokenCost: string = ethers.formatUnits(usdcTokenCost, 6);

            const accountInfo: any[] = await master.marketAccountInfo(marketId, user.address);
            const accountShareBalance: number = Number(ethers.formatUnits(accountInfo[5][outcome], 6))

            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} USDC`);
                console.log(`\t| Allowance to Market (after): ${ethers.formatUnits(allowanceAfter, 6)} USDC`);
                console.log(`\t| User share balance (outcome=${outcome}): ${accountShareBalance} shares`);
            }

            expect(allowanceAfter).be.equal(allowanceBefore);
            expect(Number(tokenCost)).be.lessThanOrEqual(buyCost);
            expect(accountShareBalance).be.lessThanOrEqual(accountShareBalanceBefore + shares);
            // Non-operator accounts can't buy shares for other accounts
            const notOperatorBuyCall: Promise<any> = master.connect(user).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            await expect(notOperatorBuyCall).to.be.revertedWith("Only Market Operator");

            // A max amount under the real cost is rejected
            await usdc.connect(admin).mint(user.address, ethers.parseUnits("1000", 6));
            await usdc.connect(admin).mint(await master.getAddress(), ethers.parseUnits("1000", 6));
            await usdc.connect(user).approve(PERMIT2_ADDRESS, ethers.parseUnits("1000000", 6));
            const lowMaxAmountIn: bigint = 1n;
            const lowNonce: bigint = nonce + 100n;
            const lowValues = {
                ...values,
                permitted: {token: tokenAddress, amount: lowMaxAmountIn},
                nonce: lowNonce,
                witness: {...values.witness, tokenAmount: lowMaxAmountIn}
            };
            const lowSignature: string = await user.signTypedData(domain, types, lowValues);
            const lowMaxCall: Promise<any> = master.connect(marketOperator).buyMarketSharesFor(
                account, marketId, outcome, sharesAmount, lowMaxAmountIn, lowNonce, deadline, lowSignature
            );
            await expect(lowMaxCall).to.be.revertedWith("Buy cost too high");
        })

        it("| Only caller accounts can BUY shares for any account with Permit2 on USDC", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 200;
            const marketId: number = 14;
            const outcome: number = 2;
            const sharesAmount: bigint = fromNumberToInt128(shares);
            const account = user.address;
            const payer = user.address;

            // Get the current market price and calculate max token in
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = Number(fromInt128toNumber(buyPriceInt128).toFixed(6));
            const maxTokenIn: number = buyCost * 1.001  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseUnits(maxTokenIn.toFixed(6), 6);

            const accountInfoBefore: any[] = await master.marketAccountInfo(marketId, account);
            const accountShareBalanceBefore: number = Number(ethers.formatUnits(accountInfoBefore[5][outcome], 6))

            // Give allowance of USDC to Permit2
            await usdc.connect(user).approve(PERMIT2_ADDRESS, maxAmountIn);

            // Sign Permit2 transfer to the master
            const masterAddress = await master.getAddress();
            const chainId = await ethers.provider.send("eth_chainId", []);
            const tokenAddress = await usdc.getAddress();
            const nonce = 5n;
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: "Permit2", chainId: chainId, verifyingContract: PERMIT2_ADDRESS};
            const types = {
                PermitWitnessTransferFrom: [
                    {name: "permitted", type: "TokenPermissions"},
                    {name: "spender", type: "address"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"},
                    {name: "witness", type: "MarketTradeWithPayer"},
                ],
                TokenPermissions: [
                    {name: "token", type: "address"},
                    {name: "amount", type: "uint256"}
                ],
                MarketTradeWithPayer: [
                    {name: "account", type: "address"},
                    {name: "marketId", type: "uint256"},
                    {name: "outcome", type: "uint256"},
                    {name: "sharesAmount", type: "int128"},
                    {name: "tokenAmount", type: "uint256"}
                ]
            };
            const values = {
                permitted: {token: tokenAddress, amount: maxAmountIn},
                spender: masterAddress,
                nonce: nonce,
                deadline: deadline,
                witness: {
                    account: account,
                    marketId: marketId,
                    outcome: outcome,
                    sharesAmount: sharesAmount,
                    tokenAmount: maxAmountIn
                }
            };
            const signature = await user.signTypedData(domain, types, values);  // In this test, user -> `payer`

            // Calculate expected costs (to be compared after)
            const buyCostPerShare: number = buyCost / shares;
            const balanceBefore: bigint = await usdc.balanceOf(account);
            const allowanceBefore: bigint = await usdc.allowance(account, masterAddress);
            if (detailsEnabled) {
                console.log(`\t| Account: ${account} (balance: ${ethers.formatUnits(balanceBefore, 6)} USDC)`);
                console.log(`\t| Payer (signer): ${payer}, Signature: ${(signature.length - 2) / 2} bytes`);
                console.log(`\t| Caller (sender): ${caller.address}`);
                console.log(`\t| Buying: outcome=${outcome}, amount=${shares}, maxIn=${maxTokenIn.toFixed(6)} USDC`);
                console.log(`\t| Allowance to Market (before): ${ethers.formatUnits(allowanceBefore, 6)} USDC`);
                console.log(`\t| Expected -> buyPrice: ${buyCostPerShare.toFixed(6)}, buyCost: ${buyCost} USDC`);
            }

            // Expired and tampered Permit2 signatures are rejected
            const expiredWithPayerSignature = await user.signTypedData(domain, types, {...values, deadline: 1});
            const expiredWithPayerCall: Promise<any> = master.connect(caller)
                .buyMarketSharesForWithPayer(
                    account, payer, marketId, outcome, sharesAmount, maxAmountIn, nonce, 1, expiredWithPayerSignature
                );
            await expect(expiredWithPayerCall).to.be.reverted;
            const tamperedWithPayerSignature: string =
                signature.slice(0, -2) + (signature.endsWith("00") ? "01" : "00");
            const tamperedWithPayerCall: Promise<any> = master.connect(caller)
                .buyMarketSharesForWithPayer(
                    account, payer, marketId, outcome, sharesAmount, maxAmountIn,
                    nonce, deadline, tamperedWithPayerSignature
                );
            await expect(tamperedWithPayerCall).to.be.reverted;

            // Use the exact cost in the permit, so the master has nothing to refund
            const exactMaxAmountIn: bigint = await master.connect(caller).buyMarketSharesForWithPayer.staticCall(
                account, payer, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            const exactValues = {
                ...values,
                permitted: {token: tokenAddress, amount: exactMaxAmountIn},
                witness: {...values.witness, tokenAmount: exactMaxAmountIn}
            };
            const exactSignature: string = await user.signTypedData(domain, types, exactValues);
            await master.connect(caller).buyMarketSharesForWithPayer(
                account, payer, marketId, outcome, sharesAmount, exactMaxAmountIn, nonce, deadline, exactSignature
            );
            const balanceAfterExactBuy: bigint = await usdc.balanceOf(account);
            expect(balanceBefore - balanceAfterExactBuy).be.equal(exactMaxAmountIn);

            // Replaying the same Permit2 signature is rejected (nonce already used)
            const replayWithPayerCall: Promise<any> = master.connect(caller)
                .buyMarketSharesForWithPayer(
                    account, payer, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
                );
            await expect(replayWithPayerCall).to.be.reverted;

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            const balanceAfter: bigint = await usdc.balanceOf(user.address);
            const allowanceAfter: bigint = await usdc.allowance(user.address, masterAddress);
            const usdcTokenCost: bigint = balanceBefore - balanceAfter;
            const costPerShare: string = ethers.formatUnits(usdcTokenCost / BigInt(shares), 6);
            const tokenCost: string = ethers.formatUnits(usdcTokenCost, 6);

            const accountInfo: any[] = await master.marketAccountInfo(marketId, user.address);
            const accountShareBalance: number = Number(ethers.formatUnits(accountInfo[5][outcome], 6))

            if (detailsEnabled) {
                console.log(`\t|   Traded -> buyPrice: ${costPerShare}, buyCost: ${tokenCost} USDC`);
                console.log(`\t| Allowance to Market (after): ${ethers.formatUnits(allowanceAfter, 6)} USDC`);
                console.log(`\t| User share balance (outcome=${outcome}): ${accountShareBalance} shares`);
            }

            expect(allowanceAfter).be.equal(allowanceBefore);
            expect(Number(tokenCost)).be.lessThanOrEqual(buyCost);
            expect(accountShareBalance).be.lessThanOrEqual(accountShareBalanceBefore + shares);
            // Non-caller accounts can't buy shares for other accounts
            const notCallerBuyCall: Promise<any> = master.connect(user).buyMarketSharesForWithPayer(
                account, payer, marketId, outcome, sharesAmount, maxAmountIn, nonce, deadline, signature
            );
            await expect(notCallerBuyCall).to.be.revertedWith("Only Caller");

            // A max amount under the real cost is rejected
            await usdc.connect(admin).mint(user.address, ethers.parseUnits("1000", 6));
            await usdc.connect(admin).mint(await master.getAddress(), ethers.parseUnits("1000", 6));
            await usdc.connect(user).approve(PERMIT2_ADDRESS, ethers.parseUnits("1000000", 6));
            const lowMaxAmountIn: bigint = 1n;
            const lowNonce: bigint = nonce + 100n;
            const lowValues = {
                ...values,
                permitted: {token: tokenAddress, amount: lowMaxAmountIn},
                nonce: lowNonce,
                witness: {...values.witness, tokenAmount: lowMaxAmountIn}
            };
            const lowSignature: string = await user.signTypedData(domain, types, lowValues);
            const lowMaxCall: Promise<any> = master.connect(caller).buyMarketSharesForWithPayer(
                account, payer, marketId, outcome, sharesAmount, lowMaxAmountIn, lowNonce, deadline, lowSignature
            );
            await expect(lowMaxCall).to.be.revertedWith("Buy cost too high");
        })

        it("| Only the market operator can SELL shares for any account with EIP-712 on USDC", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 1;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);
            const account = user.address;

            // Get the current market price and calculate min token return
            const sellPriceInt128: bigint = await master.marketSellPrice(marketId, outcome, sharesAmount);
            const sellReturn: number = Number(fromInt128toNumber(sellPriceInt128).toFixed(6));
            const minTokenOut: number = sellReturn * 0.999  // Add 0.1% of slippage
            const minAmountOut: bigint = ethers.parseUnits(minTokenOut.toFixed(6), 6);

            // Get account info before the trade (sells counter is used as EIP-712 nonce)
            const accountInfoBefore: any[] = await master.marketAccountInfo(marketId, account);
            const nonce: bigint = accountInfoBefore[1];
            const accountShareBalanceBefore: number = Number(ethers.formatUnits(accountInfoBefore[5][outcome], 6));

            // Sign EIP-712 MarketSell authorization for the master
            const masterAddress = await master.getAddress();
            const chainId = await ethers.provider.send("eth_chainId", []);
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: "PrecogMaster", version: "8", chainId: chainId, verifyingContract: masterAddress};
            const types = {
                MarketSell: [
                    {name: "account", type: "address"},
                    {name: "marketId", type: "uint256"},
                    {name: "outcome", type: "uint256"},
                    {name: "sharesAmount", type: "int128"},
                    {name: "minAmountOut", type: "uint256"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"}
                ]
            };
            const values = {
                account: account,
                marketId: marketId,
                outcome: outcome,
                sharesAmount: sharesAmount,
                minAmountOut: minAmountOut,
                nonce: nonce,
                deadline: deadline
            };
            const signature = await user.signTypedData(domain, types, values);

            // Calculate expected returns (to be compared after)
            const returnPerShare: number = sellReturn / shares;
            const balanceBefore: bigint = await usdc.balanceOf(account);
            if (detailsEnabled) {
                console.log(`\t| Account (signer): ${account}, Signature: ${(signature.length - 2) / 2} bytes`);
                console.log(`\t| Operator (sender): ${marketOperator.address}`);
                console.log(`\t| Selling: outcome=${outcome}, amount=${shares}, minOut=${minTokenOut} USDC`);
                console.log(`\t| EIP-712 nonce (account sells): ${nonce}`);
                console.log(`\t| Expected -> sellPrice: ${returnPerShare}, sellReturn: ${sellReturn} USDC`);
            }

            // A global market operator that isn't this market's operator can't sell for it
            await master.addMarketOperator(user.address); // Grant the role to a roleless account for this check
            const sellForTx = master.connect(user).sellMarketSharesFor(
                account, marketId, outcome, sharesAmount, minAmountOut,
                nonce, deadline, signature
            );
            await expect(sellForTx).to.be.revertedWith("Not allowed operator");
            await master.removeMarketOperator(user.address); // Restore the role

            // Send SELL call from the market operator to sell for account
            await master.connect(marketOperator).sellMarketSharesFor(
                account, marketId, outcome, sharesAmount, minAmountOut,
                nonce, deadline, signature
            );

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.sell(localOutcome, shares);

            const balanceAfter: bigint = await usdc.balanceOf(account);
            const preTokenReturn: bigint = balanceAfter - balanceBefore;
            const costPerShare: string = ethers.formatUnits(preTokenReturn / BigInt(shares), 6);
            const tokenReturn: string = ethers.formatUnits(preTokenReturn, 6);

            const accountInfoAfter: any[] = await master.marketAccountInfo(marketId, account);
            const accountShareBalanceAfter: number = Number(ethers.formatUnits(accountInfoAfter[5][outcome], 6))

            if (detailsEnabled) {
                console.log(`\t|   Traded -> sellPrice: ${costPerShare}, sellReturn: ${tokenReturn} USDC`);
                console.log(`\t| User share balance (outcome=${outcome}): ${accountShareBalanceAfter} shares`);
            }

            expect(Number(tokenReturn)).be.greaterThanOrEqual(sellReturn);
            expect(accountShareBalanceAfter).be.equal(accountShareBalanceBefore - shares);
            expect(accountInfoAfter[1]).be.equal(nonce + 1n);
            // Non-operator accounts can't sell shares for other accounts
            const notOperatorSellCall: Promise<any> = master.connect(user).sellMarketSharesFor(
                account, marketId, outcome, sharesAmount, minAmountOut, nonce, deadline, signature
            );
            await expect(notOperatorSellCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Only the market operator can SELL shares for a smart wallet [ERC-1271] on USDC", async function () {
            if (detailsEnabled) console.log("");
            const shares: number = 10;
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(shares);
            const masterAddress: string = await master.getAddress();

            // Install the real BasicEOABatchExecutor (BEBE) mainnet code at the user account
            // (EIP-7702 style: the wallet code runs at the EOA address, so `address(this)` is the signer)
            await ethers.provider.send("hardhat_setCode", [user.address, BEBE_BYTECODE]);
            const smartWalletAddress: string = user.address;
            const executeMode: string = "0x01000000000078210001" + "0".repeat(44);

            // Fund the smart wallet and BUY shares executing a single batch call (approve + marketBuy)
            const buyPriceInt128: bigint = await master.marketBuyPrice(marketId, outcome, sharesAmount);
            const buyCost: number = Number(fromInt128toNumber(buyPriceInt128).toFixed(6));
            const maxTokenIn: number = buyCost * 1.001;  // Add 0.1% of slippage
            const maxAmountIn: bigint = ethers.parseUnits(maxTokenIn.toFixed(6), 6);

            // Get the smart wallet shares before the buy (the wallet is the buyer and payer of the trade)
            const accountInfoBeforeBuy: any[] = await master.marketAccountInfo(marketId, smartWalletAddress);
            const accountSharesBeforeBuy: number = Number(ethers.formatUnits(accountInfoBeforeBuy[5][outcome], 6));

            await usdc.mint(smartWalletAddress, maxAmountIn);
            const approveData: string = usdc.interface.encodeFunctionData("approve", [masterAddress, maxAmountIn]);
            const buyData: string = master.interface.encodeFunctionData(
                "marketBuy", [marketId, outcome, sharesAmount, maxAmountIn]
            );
            const callsData: string = ethers.AbiCoder.defaultAbiCoder().encode(
                ["tuple(address target, uint256 value, bytes data)[]"],
                [[
                    {target: await usdc.getAddress(), value: 0, data: approveData},
                    {target: masterAddress, value: 0, data: buyData}
                ]]
            );
            const executeData: string = new ethers.Interface(BEBE_ABI).encodeFunctionData(
                "execute", [executeMode, callsData]
            );
            await user.sendTransaction({to: smartWalletAddress, data: executeData});

            // Register the trade on the local market
            const localOutcome = localMarket.outcomes[0];
            localMarket.buy(localOutcome, shares);

            // Get the smart wallet shares after the buy (the wallet is the buyer and payer of the trade)
            const accountInfoAfterBuy: any[] = await master.marketAccountInfo(marketId, smartWalletAddress);
            const smartWalletShares: number = Number(ethers.formatUnits(accountInfoAfterBuy[5][outcome], 6));

            // Get the current market price and calculate min token return
            const sellPriceInt128: bigint = await master.marketSellPrice(marketId, outcome, sharesAmount);
            const sellReturn: number = Number(fromInt128toNumber(sellPriceInt128).toFixed(6));
            const minTokenOut: number = sellReturn * 0.999;  // Add 0.1% of slippage
            const minAmountOut: bigint = ethers.parseUnits(minTokenOut.toFixed(6), 6);

            // Get smart wallet account info before the sell (sells counter is used as EIP-712 nonce)
            const accountInfoBefore: any[] = await master.marketAccountInfo(marketId, smartWalletAddress);
            const nonce: bigint = accountInfoBefore[1];
            const accountShareBalanceBefore: number = Number(ethers.formatUnits(accountInfoBefore[5][outcome], 6));
            const balanceBefore: bigint = await usdc.balanceOf(smartWalletAddress);

            // Sign EIP-712 MarketSell authorization from the smart wallet account itself
            const chainId = await ethers.provider.send("eth_chainId", []);
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: "PrecogMaster", version: "8", chainId: chainId, verifyingContract: masterAddress};
            const types = {
                MarketSell: [
                    {name: "account", type: "address"},
                    {name: "marketId", type: "uint256"},
                    {name: "outcome", type: "uint256"},
                    {name: "sharesAmount", type: "int128"},
                    {name: "minAmountOut", type: "uint256"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"}
                ]
            };
            const values = {
                account: smartWalletAddress,
                marketId: marketId,
                outcome: outcome,
                sharesAmount: sharesAmount,
                minAmountOut: minAmountOut,
                nonce: nonce,
                deadline: deadline
            };
            // Sign with a key that doesn't belong to the smart wallet: ECDSA recovery no longer
            // matches the account, so the master must fall back to ERC-1271
            const signature = await caller.signTypedData(domain, types, values);

            if (detailsEnabled) {
                console.log(`\t| Smart wallet account (BEBE code): ${smartWalletAddress}`);
                console.log(`\t| Signature: ${(signature.length - 2) / 2} bytes, nonce (account sells): ${nonce}`);
                console.log(`\t| Selling: outcome=${outcome}, amount=${shares}, minOut=${minTokenOut.toFixed(2)}`);
            }

            // ERC-1271 rejection: wallet code returning no data (result.length < 32)
            await ethers.provider.send("hardhat_setCode", [smartWalletAddress, "0x00"]);
            const rejectedCall: Promise<any> = master.connect(marketOperator).sellMarketSharesFor(
                smartWalletAddress, marketId, outcome, sharesAmount, minAmountOut,
                nonce, deadline, signature
            );
            await expect(rejectedCall).to.be.revertedWith("Invalid signature");

            // ERC-1271 acceptance: minimal wallet stub returning the `isValidSignature` magic value
            // (0x1626ba7e) for any digest/signature
            const erc1271Stub: string = "0x631626ba7e60e01b60005260206000f3";
            await ethers.provider.send("hardhat_setCode", [smartWalletAddress, erc1271Stub]);

            // Send SELL call from the market operator to sell for the smart wallet
            await master.connect(marketOperator).sellMarketSharesFor(
                smartWalletAddress, marketId, outcome, sharesAmount, minAmountOut,
                nonce, deadline, signature
            );

            // Register the trade on the local market
            localMarket.sell(localOutcome, shares);

            const balanceAfter: bigint = await usdc.balanceOf(smartWalletAddress);
            const smartWalletReturn: bigint = balanceAfter - balanceBefore;
            const tokenReturn: string = ethers.formatUnits(smartWalletReturn, 6);

            const accountInfoAfter: any[] = await master.marketAccountInfo(marketId, smartWalletAddress);
            const accountShareBalanceAfter: number = Number(ethers.formatUnits(accountInfoAfter[5][outcome], 6));

            if (detailsEnabled) {
                console.log(`\t|   Traded -> sellReturn: ${tokenReturn} USDC`);
                console.log(`\t| Smart wallet share balance (outcome=${outcome}): ${accountShareBalanceAfter} shares`);
            }

            expect(smartWalletShares).be.equal(accountSharesBeforeBuy + shares);
            expect(Number(tokenReturn)).be.greaterThanOrEqual(sellReturn);
            expect(accountShareBalanceAfter).be.equal(accountShareBalanceBefore - shares);
            expect(accountInfoAfter[1]).be.equal(nonce + 1n);

            await ethers.provider.send("hardhat_setCode", [user.address, "0x"]); // Remove the smart wallet code
            // Non-operator accounts can't sell shares for other accounts
            const notOperatorSellCall: Promise<any> = master.connect(user).sellMarketSharesFor(
                smartWalletAddress, marketId, outcome, sharesAmount, minAmountOut, nonce, deadline, signature
            );
            await expect(notOperatorSellCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Operator SELL rejects invalid EIP-712 signatures", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 14;
            const outcome: number = 1;
            const sharesAmount: bigint = fromNumberToInt128(1);
            const account: string = user.address;
            const masterAddress: string = await master.getAddress();

            // Signature nonce is the underlying market's sells counter for the account
            const accountInfo: any[] = await master.marketAccountInfo(marketId, account);
            const nonce: bigint = accountInfo[1];

            const chainId = await ethers.provider.send("eth_chainId", []);
            // Deadline is based on chain time (the local chain runs ahead of the real clock)
            const deadline: number = Number(await getCurrentBlockTimestamp()) + 3600;
            const domain = {name: "PrecogMaster", version: "8", chainId: chainId, verifyingContract: masterAddress};
            const types = {
                MarketSell: [
                    {name: "account", type: "address"},
                    {name: "marketId", type: "uint256"},
                    {name: "outcome", type: "uint256"},
                    {name: "sharesAmount", type: "int128"},
                    {name: "minAmountOut", type: "uint256"},
                    {name: "nonce", type: "uint256"},
                    {name: "deadline", type: "uint256"}
                ]
            };
            const values = {
                account: account,
                marketId: marketId,
                outcome: outcome,
                sharesAmount: sharesAmount,
                minAmountOut: 0n,
                nonce: nonce,
                deadline: deadline
            };
            const signature: string = await user.signTypedData(domain, types, values);
            const sellWith = (sig: string): Promise<any> => master.connect(marketOperator).sellMarketSharesFor(
                account, marketId, outcome, sharesAmount, 0n,
                nonce, deadline, sig
            );

            // Signature with 64 bytes (wrong length)
            await expect(sellWith(signature.slice(0, -2))).to.be.revertedWith("Invalid signature");

            // Signature with an invalid `v` value
            await expect(sellWith(signature.slice(0, -2) + "00")).to.be.revertedWith("Invalid signature");

            // Malleable twin of a valid signature (s > n/2)
            const SECP256K1_N: bigint = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
            const parsed = ethers.Signature.from(signature);
            const highS: string = ethers.concat([
                parsed.r,
                ethers.toBeHex(SECP256K1_N - BigInt(parsed.s), 32),
                ethers.toBeHex(parsed.v === 27 ? 28 : 27, 1)
            ]);
            await expect(sellWith(highS)).to.be.revertedWith("Invalid signature");

            // Signature that can't recover a signer (r = s = 0)
            const invalidSignatureCall: Promise<any> = sellWith(
                ethers.concat([ethers.ZeroHash, ethers.ZeroHash, "0x1b"])
            );
            await expect(invalidSignatureCall).to.be.revertedWith("Invalid signature");

            // Well formed signature from an account that doesn't own the shares (and has no code)
            const foreignSignature: string = await caller.signTypedData(domain, types, values);
            await expect(sellWith(foreignSignature)).to.be.revertedWith("Invalid signature");

            // Replay protection: wrong nonce and expired deadline
            const wrongNonce: bigint = nonce + 1n;
            const wrongNonceSignature: string = await user.signTypedData(domain, types, {...values, nonce: wrongNonce});
            const invalidNonceCall: Promise<any> = master.connect(marketOperator).sellMarketSharesFor(
                account, marketId, outcome, sharesAmount, 0n, wrongNonce, deadline, wrongNonceSignature
            );
            await expect(invalidNonceCall).to.be.revertedWith("Invalid nonce");

            const expiredSignature: string = await user.signTypedData(domain, types, {...values, deadline: 1});
            const invalidDeadlineCall: Promise<any> = master.connect(marketOperator).sellMarketSharesFor(
                account, marketId, outcome, sharesAmount, 0n, nonce, 1, expiredSignature
            );
            await expect(invalidDeadlineCall).to.be.revertedWith("Invalid deadline");
        })

        it("| Only the registered oracle can report results on the USDC market", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 14;
            const resultOutcome: number = 1;

            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];
            const startTimestamp: bigint = marketInfo[8];
            const endTimestamp: bigint = marketInfo[9];

            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
            const oracle: string = await createdMarket.oracle();

            const initialMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const initialResult: bigint = initialMarketResultInfo[0];
            const initialCloseTimestamp: bigint = initialMarketResultInfo[1];
            const initialReporter: string = initialMarketResultInfo[2];

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}`);
                console.log(`\t| Created Market: ${await createdMarket.getAddress()}`);
                console.log(`\t| Oracle: ${oracle}`);
                console.log(`\t| StartTimestamp: ${startTimestamp}, EndTimestamp=${endTimestamp}`);
                console.log(`\t| Initial -> CloseTimestamp: ${initialCloseTimestamp}, Result=${initialResult}`);
            }

            // Move local chain next block timestamp to be higher than endTimestamp of the market
            await ethers.provider.send("evm_setNextBlockTimestamp", [Number(endTimestamp) + 1]);

            // A random account can't report the result (checked first)
            const reportTx = createdMarket.connect(user).reportResult(marketId, resultOutcome);
            await expect(reportTx).to.be.revertedWith("Only oracle");

            // Report the result with the market's registered oracle
            await createdMarket.connect(admin).reportResult(marketId, resultOutcome);

            // Get final result information
            const finalMarketResultInfo: any[] = await master.marketResultInfo(marketId);
            const finalResult: bigint = finalMarketResultInfo[0];
            const finalCloseTimestamp: bigint = finalMarketResultInfo[1];
            const finalReporter: string = finalMarketResultInfo[2];

            if (detailsEnabled) {
                console.log(`\t|   Final -> CloseTimestamp: ${finalCloseTimestamp}, Result=${finalResult}`);
                console.log(`\t| Reporter: ${finalReporter}`);
            }

            expect(initialResult).be.equal(0);
            expect(initialCloseTimestamp).be.equal(0);
            expect(initialReporter).be.equal(oracle);
            expect(finalResult).be.equal(resultOutcome);
            expect(finalCloseTimestamp).be.greaterThan(endTimestamp);
            expect(finalReporter).be.equal(oracle);
        })

        it("| Only the market operator can withdraw all collateral from the USDC market", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 14;

            // Get all market needed info from chain
            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];

            const marketsConfigs: any[] = await master.getMarketsConfigs();
            const protocolFeeFactor: bigint = marketsConfigs[3];
            const protocolFee = 1 / Number(protocolFeeFactor);

            const marketSetupInfo: any[] = await master.marketSetupInfo(marketId);
            const initialShares: number = fromInt128toNumber(marketSetupInfo[0]);
            const fundingCollateral: bigint = marketSetupInfo[4];

            const marketResultInfo: any[] = await master.marketResultInfo(marketId);
            const result: number = Number(marketResultInfo[0]);
            const closeTimestamp: bigint = marketResultInfo[1];

            const marketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const sharesBalances: any[] = marketSharesInfo[1].map((value: bigint) => fromInt128toNumber(value));
            const redeemableShares: number = sharesBalances[result] - initialShares;
            const redeemableCollateral: bigint = ethers.parseUnits(`${redeemableShares}`, 6);

            // Get collateral balance of the master, market instance and operator
            const initialMasterCollateral: bigint = await usdc.balanceOf(await master.getAddress());
            const initialMarketCollateral: bigint = await usdc.balanceOf(marketAddress);
            const initialOperatorCollateral: bigint = await usdc.balanceOf(marketOperator.address);

            const marketProfit: bigint = initialMarketCollateral - redeemableCollateral - fundingCollateral;
            const feeAmount: bigint = marketProfit / protocolFeeFactor;

            if (detailsEnabled) {
                console.log(`\t| Protocol Fee: ${protocolFee * 100}% (factor: ${protocolFeeFactor})`);
                console.log(`\t| MarketId: ${marketId}, Address: ${marketAddress}`);
                console.log(`\t| Funding Collateral: ${ethers.formatUnits(fundingCollateral, 6)} USDC`);
                console.log(`\t| Reported Result: ${result} (closed: ${closeTimestamp})`);
                console.log(`\t| Profit: ${ethers.formatUnits(`${marketProfit}`, 6)} USDC`);
                console.log(`\t| Profit Fee: ${ethers.formatUnits(`${feeAmount}`, 6)} USDC`);
                console.log(`\t| RedeemableShares: ${redeemableShares} shares`);
                console.log(`\t| Initial -> master: ${ethers.formatUnits(initialMasterCollateral, 6)} USDC`);
                console.log(`\t|            market: ${ethers.formatUnits(initialMarketCollateral, 6)} USDC`);
                console.log(`\t|          operator: ${ethers.formatUnits(initialOperatorCollateral, 6)} USDC`);
            }

            // Send call to get all available collateral of the market (from the market operator account)
            await master.connect(marketOperator).withdrawMarketCollateral(marketId);

            const finalMasterCollateral: bigint = await usdc.balanceOf(await master.getAddress());
            const finalMarketCollateral: bigint = await usdc.balanceOf(marketAddress);
            const finalOperatorCollateral: bigint = await usdc.balanceOf(marketOperator.address);
            const withdrawnCollateral: bigint = initialMarketCollateral - finalMarketCollateral;
            const operatorWithdrawn = finalOperatorCollateral - initialOperatorCollateral;

            if (detailsEnabled) {
                console.log(`\t| final -> master balance: ${ethers.formatUnits(finalMasterCollateral, 6)} USDC`);
                console.log(`\t|          market balance: ${ethers.formatUnits(finalMarketCollateral, 6)} USDC`);
                console.log(`\t|        operator balance: ${ethers.formatUnits(finalOperatorCollateral, 6)} USDC`);
                console.log(`\t| Market Withdrawn Collateral: ${ethers.formatUnits(withdrawnCollateral, 6)} USDC`);
                console.log(`\t| Operator Withdrawn Collateral: ${ethers.formatUnits(operatorWithdrawn, 6)} USDC`);
            }

            expect(finalMarketCollateral).to.equal(redeemableCollateral);
            expect(withdrawnCollateral).to.equal(initialMarketCollateral - redeemableCollateral);
            expect(operatorWithdrawn).to.equal(fundingCollateral + marketProfit - feeAmount);
            // Non-operator accounts can't withdraw market collateral
            const notOperatorWithdrawCall: Promise<any> = master.connect(user).withdrawMarketCollateral(marketId);
            await expect(notOperatorWithdrawCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Only the market operator can redeem shares in batch after collateral withdrawal", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 14;
            const account = user.address;

            // Get all market needed info from chain
            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];

            const marketResultInfo: any[] = await master.marketResultInfo(marketId);
            const result: number = Number(marketResultInfo[0]);

            const accountInfoBefore: any[] = await master.marketAccountInfo(marketId, account);
            const sharesToRedeem: bigint = accountInfoBefore[5][result];
            const balanceBefore: bigint = await usdc.balanceOf(account);
            const accounts: string[] = [account, caller.address, marketOperator.address];

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}, Address: ${marketAddress}`);
                console.log(`\t| Account: ${account}`);
                console.log(`\t| SharesToRedeem: ${ethers.formatUnits(sharesToRedeem, 6)} YES [outcome=${result}]`);
            }

            // A global market operator that isn't this market's operator can't redeem in batch
            await master.addMarketOperator(user.address); // Grant the role to a roleless account for this check
            const redeemForTx = master.connect(user).redeemMarketSharesBatch(marketId, accounts);
            await expect(redeemForTx).to.be.revertedWith("Not allowed operator");
            await master.removeMarketOperator(user.address); // Restore the role

            // Send REDEEM batch for accounts from the market operator (it skips accounts that can't be redeemed)
            const redeems: bigint = await master.connect(marketOperator).redeemMarketSharesBatch.staticCall(
                marketId, accounts
            );
            await master.connect(marketOperator).redeemMarketSharesBatch(marketId, accounts);

            const accountInfoAfter: any[] = await master.marketAccountInfo(marketId, account);
            const redeemed: bigint = accountInfoAfter[4];
            const balanceRedeemed: bigint = await usdc.balanceOf(account) - balanceBefore;

            if (detailsEnabled) {
                console.log(`\t| Operator batch redeems: ${redeems} accounts`);
                console.log(`\t| Account redeemed: ${ethers.formatUnits(redeemed, 6)} shares`);
            }

            expect(redeems).be.equal(1n);
            expect(redeemed).be.equal(sharesToRedeem);
            expect(balanceRedeemed).be.equal(sharesToRedeem);
            // Non-operator accounts can't redeem shares in batch
            const notOperatorRedeemCall: Promise<any> = master.connect(user).redeemMarketSharesBatch(
                marketId, accounts
            );
            await expect(notOperatorRedeemCall).to.be.revertedWith("Only Market Operator");

        })

        it("| All winning shares can be redeemed ok on the USDC market (after collateral withdraw)", async function () {
            if (detailsEnabled) console.log("");
            const marketId: number = 14;

            // Get all market needed info from chain
            const marketInfo: any[] = await master.markets(marketId);
            const marketAddress: string = marketInfo[7];

            const marketSetupInfo: any[] = await master.marketSetupInfo(marketId);
            const sharesMintedOnCreation: number = fromInt128toNumber(marketSetupInfo[0]);

            const marketResultInfo: any[] = await master.marketResultInfo(marketId);
            const result: number = Number(marketResultInfo[0]);

            const initialMarketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const sharesBalances: any[] = initialMarketSharesInfo[1].map((value: bigint) => fromInt128toNumber(value));
            const redeemableShares: number = sharesBalances[result] - sharesMintedOnCreation;
            const initialRedeemedShares: number = fromInt128toNumber(initialMarketSharesInfo[2])

            const initialMarketCollateral: bigint = await usdc.balanceOf(marketAddress);

            if (detailsEnabled) {
                console.log(`\t| MarketId: ${marketId}, Address: ${marketAddress}`);
                console.log(`\t| Reported Result: ${result}, Total Redeemable Shares: ${redeemableShares} shares`);
                console.log(`\t| Initial -> collateral: ${ethers.formatUnits(initialMarketCollateral, 6)} USDC`);
                console.log(`\t|            redeemed Shares: ${initialRedeemedShares} shares`);
            }

            // Send REDEEM batch for accounts (should not revert no mather individual account state)
            const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
            const accounts: string[] = [user.address, caller.address, marketOperator.address];
            await createdMarket.connect(admin).redeemBatch(accounts);

            // Get market info after all users had redeemed
            const finalMarketSharesInfo: any[] = await master.marketSharesInfo(marketId);
            const finalRedeemedShares: number = fromInt128toNumber(finalMarketSharesInfo[2])
            const finalMarketCollateral: bigint = await usdc.balanceOf(marketAddress);

            if (detailsEnabled) {
                console.log(`\t| Final -> market collateral: ${ethers.formatUnits(finalMarketCollateral, 6)} USDC`);
                console.log(`\t|            redeemed Shares: ${finalRedeemedShares} shares`);
            }

            expect(finalRedeemedShares).to.equal(redeemableShares);
            expect(finalMarketCollateral).to.equal(0);
        })

        it("| Only the market operator can withdraw collateral at different profit levels", async function () {
            // Set protocol fee for all next markets to 5% (protocolFee = 1/protocolFeeFactor)
            await master.connect(admin).setProtocolFeeFactor(20);

            // Profit injected into each closed market: none, slight and high
            const profits: bigint[] = [0n, 1n, ethers.parseUnits('1000000000000', 6)];

            for (const marketProfit of profits) {
                // Approve PrecogMaster to use MarketOperator USDCs
                await usdc.connect(admin).mint(marketOperator.address, ethers.parseUnits('100', 6));
                await usdc.connect(marketOperator).approve(
                    await master.getAddress(),
                    await usdc.balanceOf(marketOperator.address)
                );

                if (detailsEnabled) console.log("");
                const question: string = 'Profit edge case market';
                const resolutionCriteria: string = 'Profit edge case resolution';
                const imageURL: string = 'https://ipfs.io/ipfs/profit';
                const category: string = 'CRYPTO';
                const outcomes: string[] = ['YES', 'NO'];
                const startTimestamp: number = await getCurrentBlockTimestamp();
                const endTimestamp: number = startTimestamp + 300;  // 5 min market
                const fundingUnits: number = 100;
                const funding: bigint = ethers.parseUnits(`${fundingUnits}`, 6);
                const overround: number = 500;  // 500 bps or 5% (aka market margin and max loss)
                const creator: string = admin.address;
                const collateralToken: string = await usdc.getAddress();
                const collateralFunder: string = marketOperator.address;
                const marketOracle: string = admin.address;
                const marketSellFeeFactor: number = 20; // 0.05 -> 5% (sellFee=1/sellFeeFactor)

                const emptyAddress: string = "0x0000000000000000000000000000000000000000";
                const marketData = {
                    question: question, resolutionCriteria: resolutionCriteria, imageURL: imageURL, category: category,
                    outcomes: outcomes.join(','), creator: creator, operator: emptyAddress, market: emptyAddress,
                    startTimestamp: startTimestamp, endTimestamp: endTimestamp, collateral: collateralToken,
                };
                const marketConfig = {
                    oracle: marketOracle, totalOutcomes: outcomes.length, liquidity: funding, overround: overround,
                    sellFeeFactor: marketSellFeeFactor, collateralFunding: funding, collateralFunder: collateralFunder
                };
                await master.connect(marketOperator).createMarket(marketData, marketConfig);

                const createdMarkets: bigint = await master.createdMarkets();
                const createdMarketId: number = Number(createdMarkets) - 1;
                const marketInfo: any[] = await master.markets(createdMarketId);
                const marketAddress: string = marketInfo[7];

                // Move local chain next block timestamp past the market end and report the result as oracle
                await ethers.provider.send("evm_setNextBlockTimestamp", [Number(endTimestamp) + 1]);
                const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
                await createdMarket.connect(admin).reportResult(createdMarketId, 1);

                // Get all market needed info from chain
                const marketSetupInfo: any[] = await master.marketSetupInfo(createdMarketId);
                const initialCollateral: bigint = marketSetupInfo[4];
                const marketsConfigs: any[] = await master.getMarketsConfigs();
                const protocolFeeFactor: bigint = marketsConfigs[3];
                const protocolFee = 1 / Number(protocolFeeFactor);

                // Inject the exact profit amount into the closed market
                if (marketProfit > 0n) {
                    await usdc.connect(admin).mint(admin.address, marketProfit);
                    await usdc.connect(admin).transfer(marketAddress, marketProfit);
                }

                const withdrawable: bigint = await createdMarket.getWithdrawableCollateral();
                const profit: bigint = withdrawable - initialCollateral;
                const feeAmount: bigint = profit / protocolFeeFactor;

                // Get collateral balance of the master, market instance and operator
                const initialMasterCollateral: bigint = await usdc.balanceOf(await master.getAddress());
                const initialMarketCollateral: bigint = await usdc.balanceOf(marketAddress);
                const initialOperatorCollateral: bigint = await usdc.balanceOf(marketOperator.address);

                if (detailsEnabled) {
                    console.log(`\t| MarketId: ${createdMarketId}, Address: ${marketAddress}`);
                    console.log(`\t| Protocol Fee: ${protocolFee * 100}% (factor: ${protocolFeeFactor})`);
                    console.log(`\t| Funding Collateral: ${ethers.formatUnits(initialCollateral, 6)} USDC`);
                    console.log(`\t| Profit: ${profit} wei, Profit Fee: ${feeAmount} wei`);
                    console.log(`\t| Initial -> master: ${ethers.formatUnits(initialMasterCollateral, 6)} USDC`);
                    console.log(`\t|            market: ${ethers.formatUnits(initialMarketCollateral, 6)} USDC`);
                    console.log(`\t|          operator: ${ethers.formatUnits(initialOperatorCollateral, 6)} USDC`);
                }

                // Send call to get all available collateral of the market (from the market operator account)
                const amount: bigint = await master.connect(marketOperator).withdrawMarketCollateral.staticCall(
                    createdMarketId
                );
                await master.connect(marketOperator).withdrawMarketCollateral(createdMarketId);

                const finalMasterCollateral: bigint = await usdc.balanceOf(await master.getAddress());
                const finalMarketCollateral: bigint = await usdc.balanceOf(marketAddress);
                const finalOperatorCollateral: bigint = await usdc.balanceOf(marketOperator.address);
                const operatorWithdrawn: bigint = finalOperatorCollateral - initialOperatorCollateral;

                if (detailsEnabled) {
                    console.log(`\t| final -> master balance: ${ethers.formatUnits(finalMasterCollateral, 6)} USDC`);
                    console.log(`\t|          market balance: ${ethers.formatUnits(finalMarketCollateral, 6)} USDC`);
                    console.log(`\t|        operator balance: ${ethers.formatUnits(finalOperatorCollateral, 6)} USDC`);
                    console.log(`\t| Operator Withdrawn Collateral: ${ethers.formatUnits(operatorWithdrawn, 6)} USDC`);
                }

                expect(withdrawable).to.equal(initialCollateral + marketProfit);
                expect(profit).to.equal(marketProfit);
                expect(feeAmount).to.equal(marketProfit / protocolFeeFactor);
                expect(amount).to.equal(initialCollateral + marketProfit - feeAmount);
                expect(operatorWithdrawn).to.equal(initialCollateral + marketProfit - feeAmount);
                expect(finalMasterCollateral - initialMasterCollateral).to.equal(feeAmount);
                expect(finalMarketCollateral).to.equal(0n);
            }
            // Non-operator accounts can't withdraw market collateral
            const notOperatorWithdrawCall: Promise<any> = master.connect(user).withdrawMarketCollateral(0);
            await expect(notOperatorWithdrawCall).to.be.revertedWith("Only Market Operator");

        })

        it("| Only the market operator can withdraw collateral at and below the fee factor", async function () {
            // Set protocol fee for all next markets to 5% (protocolFee = 1/protocolFeeFactor)
            await master.connect(admin).setProtocolFeeFactor(20);

            // Profit injected into each closed market: one wei below and exactly at the fee factor
            const profits: bigint[] = [19n, 20n];

            for (const marketProfit of profits) {

                // Approve PrecogMaster to use MarketOperator USDCs
                await usdc.connect(admin).mint(marketOperator.address, ethers.parseUnits('100', 6));
                await usdc.connect(marketOperator).approve(
                    await master.getAddress(),
                    await usdc.balanceOf(marketOperator.address)
                );

                if (detailsEnabled) console.log("");
                const question: string = 'Profit edge case market';
                const resolutionCriteria: string = 'Profit edge case resolution';
                const imageURL: string = 'https://ipfs.io/ipfs/profit';
                const category: string = 'CRYPTO';
                const outcomes: string[] = ['YES', 'NO'];
                const startTimestamp: number = await getCurrentBlockTimestamp();
                const endTimestamp: number = startTimestamp + 300;  // 5 min market
                const fundingUnits: number = 100;
                const funding: bigint = ethers.parseUnits(`${fundingUnits}`, 6);
                const overround: number = 500;  // 500 bps or 5% (aka market margin and max loss)
                const creator: string = admin.address;
                const collateralToken: string = await usdc.getAddress();
                const collateralFunder: string = marketOperator.address;
                const marketOracle: string = admin.address;
                const marketSellFeeFactor: number = 20; // 0.05 -> 5% (sellFee=1/sellFeeFactor)

                const emptyAddress: string = "0x0000000000000000000000000000000000000000";
                const marketData = {
                    question: question, resolutionCriteria: resolutionCriteria, imageURL: imageURL, category: category,
                    outcomes: outcomes.join(','), creator: creator, operator: emptyAddress, market: emptyAddress,
                    startTimestamp: startTimestamp, endTimestamp: endTimestamp, collateral: collateralToken,
                };
                const marketConfig = {
                    oracle: marketOracle, totalOutcomes: outcomes.length, liquidity: funding, overround: overround,
                    sellFeeFactor: marketSellFeeFactor, collateralFunding: funding, collateralFunder: collateralFunder
                };
                await master.connect(marketOperator).createMarket(marketData, marketConfig);

                const createdMarkets: bigint = await master.createdMarkets();
                const createdMarketId: number = Number(createdMarkets) - 1;
                const marketInfo: any[] = await master.markets(createdMarketId);
                const marketAddress: string = marketInfo[7];

                // Move local chain next block timestamp past the market end and report the result as oracle
                await ethers.provider.send("evm_setNextBlockTimestamp", [Number(endTimestamp) + 1]);
                const createdMarket: PrecogMarketV8 = await ethers.getContractAt('PrecogMarketV8', marketAddress);
                await createdMarket.connect(admin).reportResult(createdMarketId, 1);

                // Get all market needed info from chain
                const marketSetupInfo: any[] = await master.marketSetupInfo(createdMarketId);
                const initialCollateral: bigint = marketSetupInfo[4];
                const marketsConfigs: any[] = await master.getMarketsConfigs();
                const protocolFeeFactor: bigint = marketsConfigs[3];
                const protocolFee = 1 / Number(protocolFeeFactor);

                // Inject the exact profit amount into the closed market
                if (marketProfit > 0n) {
                    await usdc.connect(admin).mint(admin.address, marketProfit);
                    await usdc.connect(admin).transfer(marketAddress, marketProfit);
                }

                const withdrawable: bigint = await createdMarket.getWithdrawableCollateral();
                const profit: bigint = withdrawable - initialCollateral;
                const feeAmount: bigint = profit / protocolFeeFactor;

                // Get collateral balance of the master, market instance and operator
                const initialMasterCollateral: bigint = await usdc.balanceOf(await master.getAddress());
                const initialMarketCollateral: bigint = await usdc.balanceOf(marketAddress);
                const initialOperatorCollateral: bigint = await usdc.balanceOf(marketOperator.address);

                if (detailsEnabled) {
                    console.log(`\t| MarketId: ${createdMarketId}, Address: ${marketAddress}`);
                    console.log(`\t| Protocol Fee: ${protocolFee * 100}% (factor: ${protocolFeeFactor})`);
                    console.log(`\t| Funding Collateral: ${ethers.formatUnits(initialCollateral, 6)} USDC`);
                    console.log(`\t| Profit: ${profit} wei, Profit Fee: ${feeAmount} wei`);
                    console.log(`\t| Initial -> master: ${ethers.formatUnits(initialMasterCollateral, 6)} USDC`);
                    console.log(`\t|            market: ${ethers.formatUnits(initialMarketCollateral, 6)} USDC`);
                    console.log(`\t|          operator: ${ethers.formatUnits(initialOperatorCollateral, 6)} USDC`);
                }

                // Send call to get all available collateral of the market (from the market operator account)
                const amount: bigint = await master.connect(marketOperator).withdrawMarketCollateral.staticCall(
                    createdMarketId
                );
                await master.connect(marketOperator).withdrawMarketCollateral(createdMarketId);

                const finalMasterCollateral: bigint = await usdc.balanceOf(await master.getAddress());
                const finalMarketCollateral: bigint = await usdc.balanceOf(marketAddress);
                const finalOperatorCollateral: bigint = await usdc.balanceOf(marketOperator.address);
                const operatorWithdrawn: bigint = finalOperatorCollateral - initialOperatorCollateral;

                if (detailsEnabled) {
                    console.log(`\t| final -> master balance: ${ethers.formatUnits(finalMasterCollateral, 6)} USDC`);
                    console.log(`\t|          market balance: ${ethers.formatUnits(finalMarketCollateral, 6)} USDC`);
                    console.log(`\t|        operator balance: ${ethers.formatUnits(finalOperatorCollateral, 6)} USDC`);
                    console.log(`\t| Operator Withdrawn Collateral: ${ethers.formatUnits(operatorWithdrawn, 6)} USDC`);
                }

                expect(withdrawable).to.equal(initialCollateral + marketProfit);
                expect(profit).to.equal(marketProfit);
                expect(feeAmount).to.equal(marketProfit / protocolFeeFactor);
                expect(amount).to.equal(initialCollateral + marketProfit - feeAmount);
                expect(operatorWithdrawn).to.equal(initialCollateral + marketProfit - feeAmount);
                expect(finalMasterCollateral - initialMasterCollateral).to.equal(feeAmount);
                expect(finalMarketCollateral).to.equal(0n);
            }

            // Non-operator accounts can't withdraw market collateral
            const notOperatorWithdrawCall: Promise<any> = master.connect(user).withdrawMarketCollateral(0);
            await expect(notOperatorWithdrawCall).to.be.revertedWith("Only Market Operator");
        })
        it("| A master can fund a custom market from its own balance", async function () {
            if (detailsEnabled) console.log("");
            const masterAddress: string = await master.getAddress();
            const preAddress: string = await pre.getAddress();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";

            await master.connect(admin).addAllowedReceiver(masterAddress);
            await master.connect(admin).ownedTokenMint(preAddress, masterAddress, ethers.parseEther("100"));

            const funding: bigint = ethers.parseEther("100");
            const marketData = {
                question: "Master funded market", resolutionCriteria: "Master funded criteria",
                imageURL: "", category: "", outcomes: "YES,NO",
                creator: caller.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: preAddress,
            };
            const marketConfig = {
                oracle: admin.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 20, collateralFunding: funding, collateralFunder: masterAddress,
            };
            await master.connect(caller).createCustomMarket(marketData, marketConfig);

            const createdMarkets: bigint = await master.createdMarkets();
            const marketId: number = Number(createdMarkets) - 1;
            expect((await master.markets(marketId))[7]).to.not.equal(emptyAddress);
        })

        it("| USDT-style collateral without approve return data can be used", async function () {
            if (detailsEnabled) console.log("");
            const masterAddress: string = await master.getAddress();
            const emptyAddress: string = "0x0000000000000000000000000000000000000000";
            const funding: bigint = ethers.parseUnits("1000", 6);

            const FakeUSDT = await ethers.getContractFactory("FakeUSDT");
            const usdt = await FakeUSDT.deploy(admin.address);
            const usdtAddress: string = await usdt.getAddress();
            await master.connect(admin).addAllowedCollateral(usdtAddress);
            await usdt.connect(admin).mint(marketOperator.address, funding);
            await usdt.connect(marketOperator).approve(masterAddress, funding);

            const marketData = {
                question: "USDT collateral market", resolutionCriteria: "USDT collateral criteria",
                imageURL: "", category: "", outcomes: "YES,NO",
                creator: marketOperator.address, operator: emptyAddress, market: emptyAddress,
                startTimestamp: 0, endTimestamp: 0, collateral: usdtAddress,
            };
            const marketConfig = {
                oracle: admin.address, totalOutcomes: 2, liquidity: funding, overround: 500,
                sellFeeFactor: 100_000, collateralFunding: funding,
                collateralFunder: marketOperator.address,
            };
            await master.connect(marketOperator).createMarket(marketData, marketConfig);

            const createdMarkets: bigint = await master.createdMarkets();
            const marketId: number = Number(createdMarkets) - 1;
            const marketAddress: string = (await master.markets(marketId))[7];
            expect(marketAddress).to.not.equal(emptyAddress);
            expect(await usdt.balanceOf(marketAddress)).be.equal(funding);
            expect(await usdt.balanceOf(masterAddress)).be.equal(0n);

            // No-return transfers are also supported on market trades
            const market = await ethers.getContractAt("PrecogMarketV8", marketAddress);
            await usdt.connect(admin).mint(user.address, funding);
            await usdt.connect(user).approve(marketAddress, funding);
            const userBalanceBefore: bigint = await usdt.balanceOf(user.address);
            await market.connect(user).buy(1, fromNumberToInt128(1), funding);
            const userBalanceAfterBuy: bigint = await usdt.balanceOf(user.address);
            expect(userBalanceAfterBuy).be.lessThan(userBalanceBefore);
            await market.connect(user).sell(1, fromNumberToInt128(1), 0);
            expect(await usdt.balanceOf(user.address)).be.greaterThan(userBalanceAfterBuy);

            await master.connect(admin).removeAllowedCollateral(usdtAddress);
        })

    })
})

// Helper to check contract size (run from packages/hardhat):
// node -p "require('./artifacts/contracts/PrecogMasterV8M.sol/PrecogMasterV8M.json').deployedBytecode.length/2-1"
