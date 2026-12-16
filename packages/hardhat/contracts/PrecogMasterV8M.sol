// SPDX-License-Identifier: MIT
pragma solidity 0.7.6;
pragma abicoder v2;

import "@openzeppelin/contracts/proxy/Clones.sol";
import "./AccessControlMin.sol";  // Minified version of @openzeppelin/contracts v5.7.0 AccessControl
import "./SafeERC20Min.sol";  // Minified version of @openzeppelin/contracts v5.7.0 SafeERC20
import "./IERC1271Min.sol";
import "./IPermitsMin.sol";
import "./IPrecogMarketV8.sol";
import "./IPrecogTokenMin.sol";

/**
 * @title PrecogMaster: Manager and factory of Precog markets
 * @author Marto (https://github.com/0xMarto)
 * @dev Feel free to leave any code improvements (DMs are open @0xMarto)
 */
contract PrecogMasterV8M is AccessControl {
    using SafeERC20 for IERC20;
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant CALLER_ROLE = keccak256("CALLER_ROLE");
    bytes32 public constant MARKET_OPERATOR_ROLE = keccak256("MARKET_OPERATOR_ROLE");
    address public constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    // State objects
    struct MarketData {
        string question;
        string resolutionCriteria;
        string imageURL;
        string category;
        string outcomes;
        address creator;
        address operator;
        address market;
        uint256 startTimestamp;  // Market reference variable (cached for gas optimization)
        uint256 endTimestamp;  // Market reference variable (cached for gas optimization)
        address collateral;  // Market reference variable (cached for gas optimization)
    }

    struct MarketConfig {
        address oracle;
        uint256 totalOutcomes;
        uint256 liquidity;
        uint256 overround;
        int256 sellFeeFactor;
        uint256 collateralFunding;
        address collateralFunder;
    }

    // Public variables
    uint256 public createdMarkets;  // Total markets created
    mapping(uint256 => MarketData) public markets;  // Market data of created markets
    mapping(address => bool) public allowedOracles;  // Whitelisted market oracles for market operators
    mapping(address => bool) public allowedCollaterals;  // Whitelisted market collaterals for market operators
    mapping(address => bool) public allowedReceivers;  // Allowed receivers of market funding withdrawals
    mapping(address => bool) public ownedCollaterals;  // Special collaterals owned by this contract

    // Private variables
    address private baseMarket; // Market recipe for all created markets by this contract
    uint256 private marketMinOverround;  // Min overround for market operators
    int256 private marketMinSellFeeFactor;  // Max sell fee overround for market operators (negative means disabled)
    uint256 private protocolFeeFactor;  // Used to calculate protocol fee for market operators
    uint8 private unlocked;  // No reentrancy flag

    // EIP-712 domain for MarketSell signatures (name "PrecogMaster", version "8")
    bytes32 internal constant EIP712_HASHED_NAME = keccak256("PrecogMaster");
    bytes32 internal constant EIP712_HASHED_VERSION = keccak256("8");

    // Internal constants (used for Permit2 Witness validations)
    bytes32 internal constant TRADE_HASH = keccak256("MarketTrade(uint256 marketId,uint256 outcome,int128 sharesAmount,uint256 tokenAmount)");
    string internal constant TRADE_WITNESS_TYPES = "MarketTrade witness)MarketTrade(uint256 marketId,uint256 outcome,int128 sharesAmount,uint256 tokenAmount)TokenPermissions(address token,uint256 amount)";
    bytes32 internal constant TRADE_WITH_PAYER_HASH = keccak256("MarketTradeWithPayer(address account,uint256 marketId,uint256 outcome,int128 sharesAmount,uint256 tokenAmount)");
    string internal constant TRADE_WITH_PAYER_WITNESS_TYPES = "MarketTradeWithPayer witness)MarketTradeWithPayer(address account,uint256 marketId,uint256 outcome,int128 sharesAmount,uint256 tokenAmount)TokenPermissions(address token,uint256 amount)";

    // Events emitted
    event MarketCreated(address indexed creator, address indexed operator, uint256 id, address market);

    // Modifiers
    modifier onlyAdmin() {
        require(hasRole(ADMIN_ROLE, msg.sender), "Only Admin");
        _;
    }

    /** @dev CALLER_ROLE is a protocol-internal role; grant only to audited protocol servers. */
    modifier onlyCaller() {
        require(hasRole(CALLER_ROLE, msg.sender), "Only Caller");
        _;
    }

    modifier onlyMarketOperator() {
        require(hasRole(MARKET_OPERATOR_ROLE, msg.sender), "Only Market Operator");
        _;
    }

    modifier lock() {
        require(unlocked == 1, "Locked");
        unlocked = 2;   // Activate lock! (enter critical section)
        _;
        unlocked = 1;   // Deactivate lock! (exit critical section)
    }

    // Functions
    constructor(address initialAdmin) {
        // Grant DEFAULT_ADMIN_ROLE to the initial admin (this is the admin to the ADMIN_ROLE list)
        _grantRole(DEFAULT_ADMIN_ROLE, initialAdmin);
        // Set ADMIN_ROLE as admin of CALLER_ROLE and MARKET_OPERATOR_ROLE list
        _setRoleAdmin(CALLER_ROLE, ADMIN_ROLE);
        _setRoleAdmin(MARKET_OPERATOR_ROLE, ADMIN_ROLE);
        // Grant ADMIN_ROLE to initial Admin (this enables to call "addAdmin" helper function)
        _grantRole(ADMIN_ROLE, initialAdmin);
    }

    /**
     * @notice Buys shares for the specified outcome in the desired market
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome index of which shares are being bought (e.g.: 1 for YES, 2 for NO)
     * @param sharesAmount Number of outcome shares to buy (as a signed 64.64-bit fixed point number)
     * @param maxAmountIn Max amount of collateral tokens willing to spend (slippage protection)
     * @return amountIn Actual amount of collateral tokens spent on the trade
     */
    function marketBuy(uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn) external lock
    returns (uint256 amountIn) {
        // Get market and collateral from received market id
        MarketData storage marketData = markets[marketId];
        IERC20 marketCollateral = IERC20(marketData.collateral);

        // Get maxAmountIn of tokens from the buyer to this contract (this reverts if there is no balance or allowance)
        marketCollateral.safeTransferFrom(msg.sender, address(this), maxAmountIn);

        amountIn = _marketBuy(marketData.market, msg.sender, address(this), outcome, sharesAmount, maxAmountIn);
        // If there is any leftover, return tokens to sender
        if (amountIn < maxAmountIn) {
            // SafeMath not needed (amountIn < maxAmountIn)
            marketCollateral.safeTransfer(msg.sender, maxAmountIn - amountIn);
        }
        return amountIn;
    }

    /** @notice Executes a market buy and enforces the max cost slippage check */
    function _marketBuy(
        address market, address buyer, address payer, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn
    ) internal returns (uint256 amountIn) {
        amountIn = IPrecogMarketV8(market).buyFor(buyer, payer, outcome, sharesAmount);
        require(amountIn <= maxAmountIn, "Buy cost too high");
    }

    /**
     * @notice Buys shares using EIP-2612 permit signature for gasless approval (advanced, gas-optimized path)
     * @dev The permit signature must approve the Market contract directly (not Master) as the spender.
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome index of which shares are being bought (e.g.: 1 for YES, 2 for NO)
     * @param sharesAmount Number of outcome shares to buy (as a signed 64.64-bit fixed point number)
     * @param maxAmountIn Max amount of collateral tokens willing to spend (slippage protection)
     * @param deadline Unix timestamp after which the permit signature expires
     * @param v Recovery byte of the ECDSA signature
     * @param r First 32 bytes of the ECDSA signature
     * @param s Second 32 bytes of the ECDSA signature
     * @return amountIn Actual amount of collateral tokens spent on the trade
     */
    function marketBuyWithPermit(
        uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn,
        uint256 deadline, uint8 v, bytes32 r, bytes32 s
    ) external lock returns (uint256 amountIn) {
        // Give allowance from the sender to received market contract with permit (eip-2612) signature
        // Dev Note: The signature should be sign with the Market instance as spender (to avoid extra gas costs)
        MarketData storage marketData = markets[marketId];
        IERC20Permit(marketData.collateral).permit(msg.sender, marketData.market, maxAmountIn, deadline, v, r, s);

        // Permit approves maxAmountIn; unused allowance remains until deadline. Avoid infinite permits.

        // Send special BUY to market contract (with the sender as `buyer` and `payer`)
        amountIn = _marketBuy(marketData.market, msg.sender, msg.sender, outcome, sharesAmount, maxAmountIn);
        return amountIn;
    }

    /**
     * @notice Buys shares using Permit2 signature for gasless approval (single transaction, any token)
     * @dev This function uses Uniswap's Permit2 contract for signature-based token transfers.
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome index of which shares are being bought (e.g.: 1 for YES, 2 for NO)
     * @param sharesAmount Number of outcome shares to buy (as a signed 64.64-bit fixed point number)
     * @param maxAmountIn Max amount of collateral tokens willing to spend (slippage protection)
     * @param nonce Unique value to prevent signature replay (from Permit2 contract)
     * @param deadline Unix timestamp after which the permit signature expires
     * @param sig Permit2 signature authorizing the transfer
     * @return amountIn Actual amount of collateral tokens spent on the trade
     */
    function marketBuyWithPermit2(
        uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn,
        uint256 nonce, uint256 deadline, bytes calldata sig
    ) external lock returns (uint256 amountIn) {
        // Get market and collateral from received market id
        MarketData storage marketData = markets[marketId];
        address marketCollateral = marketData.collateral;

        // Get maxAmountIn of tokens from the buyer to this contract with Permit2 signature
        _permit2TransferFrom(marketCollateral, msg.sender, address(this), maxAmountIn, nonce, deadline, sig);

        amountIn = _marketBuy(marketData.market, msg.sender, address(this), outcome, sharesAmount, maxAmountIn);
        // If there is any leftover, return tokens to sender
        if (amountIn < maxAmountIn) {
            // SafeMath not needed (amountIn < maxAmountIn)
            IERC20(marketCollateral).safeTransfer(msg.sender, maxAmountIn - amountIn);
        }
        return amountIn;
    }

    /** @notice Pulls tokens with a Permit2 signature transfer */
    function _permit2TransferFrom(
        address token, address owner, address to, uint256 amount, uint256 nonce, uint256 deadline, bytes calldata sig
    ) internal {
        IPermit2(PERMIT2).permitTransferFrom(
            IPermit2.PermitTransferFrom(
                IPermit2.TokenPermissions(token, amount),
                nonce,
                deadline
            ),
            IPermit2.SignatureTransferDetails(to, amount),
            owner,
            sig
        );
    }

    /**
     * @notice Buys shares for the specified outcome in an owned-collateral market (advanced, non-approve path)
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome index of which shares are being bought (e.g.: 1 for YES, 2 for NO)
     * @param sharesAmount Number of outcome shares to buy (as a signed 64.64-bit fixed point number)
     * @param maxAmountIn Max amount of collateral tokens willing to spend (slippage protection)
     * @return amountIn Actual amount of collateral tokens spent on the trade
     */
    function ownedMarketBuy(uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn) external lock
    returns (uint256 amountIn) {
        // Validate collateral based on received market id
        MarketData storage marketData = markets[marketId];
        address marketCollateral = marketData.collateral;
        require(ownedCollaterals[marketCollateral], "Not owned collateral");

        // Move the max amount to this contract (no approve needed)
        IPrecogToken(marketCollateral).move(msg.sender, address(this), maxAmountIn);

        amountIn = _marketBuy(marketData.market, msg.sender, address(this), outcome, sharesAmount, maxAmountIn);
        // If there is any leftover, return tokens to sender
        if (amountIn < maxAmountIn) {
            // SafeMath not needed (amountIn < maxAmountIn)
            IERC20(marketCollateral).safeTransfer(msg.sender, maxAmountIn - amountIn);
        }
        return amountIn;
    }

    /**
     * @notice Sells shares for the specified outcome in the desired market
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome of which shares are being sold (e.g.: 1 for YES, 2 for NO)
     * @param sharesAmount Number of outcome shares to sell (as a signed 64.64-bit fixed point number)
     * @param minAmountOut Min amount of collateral tokens to obtain (slippage protection)
     * @return amountOut Token amount obtain from selling the specified amount of shares
     */
    function marketSell(uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 minAmountOut) external lock
    returns (uint256 amountOut) {
        // Note: All input validations are enforced at the Market layer
        amountOut = _marketSell(markets[marketId].market, msg.sender, msg.sender, outcome, sharesAmount, minAmountOut);
        return amountOut;
    }

    /** @notice Executes a market sell and enforces the min return slippage check */
    function _marketSell(
        address market, address seller, address receiver, uint256 outcome, int128 sharesAmount, uint256 minAmountOut
    ) internal returns (uint256 amountOut) {
        amountOut = IPrecogMarketV8(market).sellFor(seller, receiver, outcome, sharesAmount);
        require(amountOut >= minAmountOut, "Sell return too low");
    }

    /**
     * @notice Redeems the total sender shares in the desired market
     * @param marketId Unique market identifier
     * @return shares Number of shares redeemed
     */
    function marketRedeemShares(uint256 marketId) external lock returns (uint256 shares) {
        return IPrecogMarketV8(markets[marketId].market).redeemFor(msg.sender);
    }

    /**
     * @notice Gets the cost of buying the specified amount of outcome shares in the desired market
     * @dev Helper function to get the current cost of buying shares.
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome for which tokens are being bought
     * @param sharesAmount Number of outcome shares to buy (as signed 64.64-bit fixed point number)
     * @return tokenCost The token cost amount (as a signed 64.64-bit fixed point number)
     */
    function marketBuyPrice(uint256 marketId, uint256 outcome, int128 sharesAmount) external view
    returns (int128 tokenCost) {
        return IPrecogMarketV8(markets[marketId].market).buyPrice(outcome, sharesAmount);
    }

    /**
     * @notice Gets the return from selling the specified amount of outcome shares in the desired market
     * @dev Helper function to get the current return from selling shares.
     * @param marketId Unique market identifier to trade
     * @param outcome The outcome for which shares are being sold
     * @param sharesAmount The number of outcome shares to sell (as signed 64.64-bit fixed point number)
     * @return tokenReturn The token return amount (as a signed 64.64-bit fixed point number)
     */
    function marketSellPrice(uint256 marketId, uint256 outcome, int128 sharesAmount) external view
    returns (int128 tokenReturn) {
        return IPrecogMarketV8(markets[marketId].market).sellPrice(outcome, sharesAmount);
    }

    /**
     * @notice Gets market buy and sell prices for all outcomes of the desired market
     * @dev Helper function to fast calculate market prediction and spreads.
     * @param marketId unique market identifier to trade
     * @return buyPrices buy price of 1 share for all outcomes (indexed by outcome)
     * @return sellPrices sell price of 1 share for all outcomes (indexed by outcome)
     */
    function marketPrices(uint256 marketId) external view
    returns (uint256[] memory buyPrices, uint256[] memory sellPrices) {
        return IPrecogMarketV8(markets[marketId].market).getPrices();
    }

    /**
     * @notice Gets market result summary of the desired market
     * @dev Helper function to show closed market info.
     * @param marketId unique market identifier to trade
     * @return result Reported market result outcome
     * @return closed Timestamp when the market result was reported
     * @return reporter Address of the market result reporter (market oracle)
     */
    function marketResultInfo(uint256 marketId) external view
    returns (uint256 result, uint256 closed, address reporter) {
        IPrecogMarketV8 createdMarket = IPrecogMarketV8(markets[marketId].market);

        // Get market result info
        result = createdMarket.result();
        closed = createdMarket.closeTimestamp();
        reporter = createdMarket.oracle();
        return (result, closed, reporter);
    }

    /**
     * @notice Gets the market setup parameters
     * @dev Helper function to show market setup info.
     * @param marketId Unique market identifier
     * @return initialShares The total initial shares minted for each outcome [ qi ]
     * @return alpha The calculated alpha the market [ overround/(n.log(n)) ]
     * @return outcomes Total amount of possible outcomes of the market [ n ]
     * @return sellFeeFactor used to mitigate token leaks and calculate sell fees [ 1/sellFeeFactor ]
     * @return initialCollateral The total initial collateral received on market setup [ funding ]
     */
    function marketSetupInfo(uint256 marketId) external view
    returns (int128 initialShares, int128 alpha, uint256 outcomes, int128 sellFeeFactor, uint256 initialCollateral) {
        IPrecogMarketV8 createdMarket = IPrecogMarketV8(markets[marketId].market);
        (initialShares, alpha, outcomes, sellFeeFactor, initialCollateral) = createdMarket.getMarketSetupInfo();
    }

    /**
     * @notice Gets the current market state info of the desired market
     * @dev Helper function to show general market shares info.
     * @param marketId unique market identifier
     * @return totalShares Current total shares minted for all outcomes of the market
     * @return sharesBalances All shares balances (indexed by outcome)
     * @return redeemed Total redeemed shares of the reported outcome
     * @return cost Total redeemed shares of the reported outcome
     * @return buys Buys counter of the market
     * @return sells Sells counter of the market
     */
    function marketSharesInfo(uint256 marketId) external view returns (
        int128 totalShares, int128[] memory sharesBalances, int128 redeemed, int128 cost, uint256 buys, uint256 sells
    ) {
        IPrecogMarketV8 createdMarket = IPrecogMarketV8(markets[marketId].market);
        (totalShares, sharesBalances, redeemed, cost, buys, sells) = createdMarket.getMarketInfo();
    }

    /**
     * @notice Gets market account information for a specific market
     * @dev Returns trading statistics and outcome share balances for an account in the specified market.
     * @param marketId Unique market identifier
     * @param account Address of the account to query
     * @return buys Total number of buy transactions executed by this account
     * @return sells Total number of sell transactions executed by this account
     * @return deposited Total collateral deposited through buy transactions (cumulative)
     * @return withdrawn Total collateral withdrawn through sell transactions (cumulative)
     * @return redeemed Total collateral redeemed after market closure (0 if not redeemed yet)
     * @return balances Share balances for each outcome, indexed by outcome (balances[0] always unused)
     */
    function marketAccountInfo(uint256 marketId, address account) external view returns (
        uint256 buys, uint256 sells, uint256 deposited, uint256 withdrawn, uint256 redeemed, uint256[] memory balances
    ) {
        IPrecogMarketV8 market = IPrecogMarketV8(markets[marketId].market);
        // Get trading stats on received account for selected market
        (buys, sells, deposited, withdrawn, redeemed) = market.getAccountStats(account);
        // Get outcome balances on received account for selected market
        balances = market.getAccountOutcomeBalances(account);
    }

    /**
     * @notice Gets collateral token information for a specific market
     * @dev Returns ERC20 token details (address, name, symbol, decimals) used on the market.
     * @param marketId Unique market identifier
     * @return token Collateral token contract address
     * @return name Token name (e.g., "USD Coin")
     * @return symbol Token symbol (e.g., "USDC")
     * @return decimals Token decimals (e.g., 6 for USDC, 18 for DAI)
     */
    function marketCollateralInfo(uint256 marketId) external view
    returns (address token, string memory name, string memory symbol, uint8 decimals) {
        IPrecogToken collateral = IPrecogToken(markets[marketId].collateral);
        return (address(collateral), collateral.name(), collateral.symbol(), collateral.decimals());
    }

    /**
     * @notice Gets the global market creation configuration and protocol parameters
     * @dev Returns parameters used to validate and configure new markets created by operators.
     * @return implementation Address of the base market implementation contract used for cloning
     * @return minOverround Minimum overround (in basis points) required for market creation
     * @return minSellFeeFactor Minimum sell fee factor allowed (negative value disables validation)
     * @return feeFactor Protocol fee factor used to calculate fees on market profits (fee = 1 / feeFactor)
     */
    function getMarketsConfigs() external view
    returns (address implementation, uint256 minOverround, int256 minSellFeeFactor, uint256 feeFactor) {
        return (baseMarket, marketMinOverround, marketMinSellFeeFactor, protocolFeeFactor);
    }

    /*//////////////////////////////////////////////////////////////
                        MARKET OPERATOR FUNCTIONS
              Functions for whitelisted trusted market creators.
    //////////////////////////////////////////////////////////////*/

    /**
     * @notice Creates a new prediction market with the specified configuration
     * @dev Allows market operators to deploy a minimal proxy clone of the "baseMarket" implementation.
     * @param data Market metadata including question, resolution criteria, outcomes, dates, and collateral
     * @param config Market parameters including oracle, liquidity, overround, and fee settings
     * @return newMarketId Unique identifier for the newly created market
     */
    function createMarket(MarketData memory data, MarketConfig memory config) external onlyMarketOperator lock
    returns (uint256 newMarketId) {
        // Validate market data variables
        require(bytes(data.question).length > 0, "Invalid question");
        require(bytes(data.resolutionCriteria).length > 0, "Invalid resolution criteria");
        require(bytes(data.outcomes).length > 0, "Invalid outcomes");
        require(allowedCollaterals[data.collateral], 'Collateral not allowed');
        require(data.startTimestamp <= data.endTimestamp, "Invalid dates");

        // Validate market config variables
        require(allowedOracles[config.oracle], 'Oracle not allowed');
        require(config.liquidity >= config.collateralFunding, 'Invalid liquidity');
        require(config.overround >= marketMinOverround, 'Invalid overround');
        require(config.sellFeeFactor >= marketMinSellFeeFactor, 'Invalid sell fee factor');
        require(config.collateralFunder == msg.sender, 'Invalid funder');

        // Populate fields controlled by this contract
        data.operator = msg.sender;
        data.market = address(0);

        newMarketId = _createMarket(data, config);
        return newMarketId;
    }

    /** @notice Internal function to deploy and configure a new market contract */
    function _createMarket(MarketData memory md, MarketConfig memory mc) internal returns (uint256) {
        // Validate that the market counter has room for one more id (no overflow)
        require(createdMarkets < type(uint256).max, "Max amount of markets reached");
        // Deploy a new market contract and initialize it with the collateral token
        address newMarketAddress = Clones.clone(baseMarket);
        IPrecogMarketV8 newMarket = IPrecogMarketV8(newMarketAddress);
        newMarket.initialize(md.collateral);

        // Get funding amount from funder to this contract (skipped if the collateralFunder is this contract)
        // Funder is validated by the entry point and has approved this contract.
        if (mc.collateralFunder != address(this)) {
            IERC20(md.collateral).safeTransferFrom(mc.collateralFunder, address(this), mc.collateralFunding);
        }
        // Pre approve all trades from this contract to the new Market contract
        // Clone is owned by this master; transfer ownership only to a trusted address (see warning).
        IERC20(md.collateral).approve(newMarketAddress, type(uint256).max);

        uint256 newId = createdMarkets;
        // Calculate new market id and Setup deployed new market
        if (mc.liquidity == mc.collateralFunding) {
            // Setup a Full Liquidity market
            newMarket.setup(newId, mc.oracle, mc.totalOutcomes, mc.liquidity, mc.overround);
        } else {
            // Setup a Virtual Liquidity market
            newMarket.setupVL(newId, mc.oracle, mc.totalOutcomes, mc.liquidity, mc.overround, mc.collateralFunding);
        }
        newMarket.updateDates(md.startTimestamp, md.endTimestamp);
        if (mc.sellFeeFactor >= 0) newMarket.updateSellFeeFactor(uint256(mc.sellFeeFactor));

        // Save created market address and save it in local storage (indexed by market id)
        md.market = newMarketAddress;
        markets[newId] = md;

        // Increase created markets counter, emit event and return new market id
        createdMarkets = newId + 1; // SafeMath not needed (newId == createdMarkets && createdMarkets < max uint256)
        emit MarketCreated(md.creator, md.operator, newId, newMarketAddress);
        return newId;
    }

    /**
     * @notice Withdraws available collateral (initial funding + profits) from an already closed market
     * @dev Allows market operators to withdraw collateral from a market (protocol fee could be applied).
     * @param marketId Unique market identifier
     * @return amount Total collateral withdrawn (after protocol fee deduction, if applicable)
     */
    function withdrawMarketCollateral(uint256 marketId) external onlyMarketOperator lock returns (uint256 amount) {
        // Verify if the sender is the registered market operator of received market
        require(msg.sender == markets[marketId].operator, "Not allowed operator");

        // Get amount available to be withdraw after all winning shares redeems (initial collateral + profit)
        IPrecogMarketV8 market = IPrecogMarketV8(markets[marketId].market);
        amount = market.withdrawAvailableCollateral(address(this));

        // Apply protocol fee (only some value was set)
        if (protocolFeeFactor > 0) {
            // Get market initial collateral amount
            (,,,,uint256 initialCollateral) = market.getMarketSetupInfo();

            // Verify if there is some market profit (protocol fee it's only applied on profitable markets)
            if (amount > initialCollateral) {
                uint256 marketProfit = amount - initialCollateral;  // SafeMath not needed (amount > initialCollateral)
                uint256 feeAmount = marketProfit / protocolFeeFactor;  // SafeMath not needed (protocolFeeFactor > 0)
                // Re-calculate amount to transfer (after subtracting protocol fees)
                amount = amount - feeAmount;  // SafeMath not needed (feeAmount <= marketProfit <= amount)
            }
        }

        // Transfer withdrawn collateral to operator
        IERC20(markets[marketId].collateral).safeTransfer(msg.sender, amount);
        return amount;
    }

    /**
     * @notice Buys shares for an account using a signed Permit2 transfer
     * @dev Allows market operators to execute buys for accounts via gasless Permit2 signatures.
     * @param account Address that will receive the purchased shares
     * @param marketId Unique market identifier
     * @param outcome Outcome index for which shares are being bought (e.g., 1=YES, 2=NO)
     * @param sharesAmount Number of shares to buy (64.64 fixed point)
     * @param maxAmountIn Max amount of collateral tokens willing to spend (slippage protection)
     * @param nonce Permit2 nonce to prevent signature replay
     * @param deadline Unix timestamp after which signature expires
     * @param sig Permit2 signature from the account authorizing the transfer
     * @return amountIn Actual collateral spent on the purchase
     */
    function buyMarketSharesFor(
        address account, uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn,
        uint256 nonce, uint256 deadline, bytes calldata sig
    ) external onlyMarketOperator lock returns (uint256 amountIn) {
        // Get market from received market id
        MarketData storage marketData = markets[marketId];

        // Verify if the sender is the registered market operator of received market
        require(msg.sender == marketData.operator, "Not allowed operator");

        // Get maxAmountIn of tokens from the buyer to this contract with Permit2 signature (with witness)
        address collateral = marketData.collateral;
        bytes32 witness = keccak256(abi.encode(TRADE_HASH, marketId, outcome, sharesAmount, maxAmountIn));

        _permit2WitnessTransferFrom(
            collateral,                 // Token address
            account,                    // Owner of the tokens
            address(this),              // Receiver of the tokens
            maxAmountIn,                // Transfer amount
            nonce,                      // Prevents signature replay
            deadline,                   // Limit block number to use the signature
            witness,                    // Witness hash
            TRADE_WITNESS_TYPES,        // Witness type string
            sig                         // Signature
        );
        amountIn = _marketBuy(marketData.market, account, address(this), outcome, sharesAmount, maxAmountIn);
        // If there is any leftover, return tokens to sender
        if (amountIn < maxAmountIn) {
            // SafeMath not needed (amountIn < maxAmountIn above)
            IERC20(collateral).safeTransfer(account, maxAmountIn - amountIn);
        }
        return amountIn;
    }

    /** @notice Pulls tokens with a Permit2 witness signature transfer */
    function _permit2WitnessTransferFrom(
        address token, address owner, address to, uint256 amount, uint256 nonce, uint256 deadline,
        bytes32 witness, string memory witnessTypeString, bytes calldata sig
    ) internal {
        IPermit2(PERMIT2).permitWitnessTransferFrom(
            IPermit2.PermitTransferFrom(
                IPermit2.TokenPermissions(token, amount),
                nonce,
                deadline
            ),
            IPermit2.SignatureTransferDetails(to, amount),
            owner,
            witness,
            witnessTypeString,
            sig
        );
    }

    /**
     * @notice Sells shares for an account using a signed Permit2 transfer
     * @dev Allows market operators to execute sells for accounts via gasless Permit2 signatures.
     * @param account Address selling the shares and receiving the collateral payout
     * @param marketId Unique market identifier
     * @param outcome Outcome index for which shares are being sold (e.g., 1=YES, 2=NO)
     * @param sharesAmount Number of shares to sell (64.64 fixed point)
     * @param minAmountOut Minimum amount of collateral tokens expected to receive (slippage protection)
     * @param nonce Underlying market's internal `sells` counter to prevent signature replay
     * @param deadline Unix timestamp after which signature expires
     * @param sig EIP-712 signature from the account authorizing the sell operation
     * @return amountOut Actual collateral received from the sale and sent to account
     */
    function sellMarketSharesFor(
        address account, uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 minAmountOut,
        uint256 nonce, uint256 deadline, bytes calldata sig
    ) external onlyMarketOperator lock returns (uint256 amountOut) {
        // Get market from received market id
        MarketData storage marketData = markets[marketId];

        // Verify if the sender is the registered market operator of received market
        require(msg.sender == marketData.operator, "Not allowed operator");

        // Get account sells counter to be used as signature nonce
        (,uint256 currentSells,,,) = IPrecogMarketV8(marketData.market).getAccountStats(account);

        // Verify signature using EIP-712 or ERC-1271
        _verifySignature(
            account, marketId, outcome, sharesAmount, minAmountOut,
            nonce, deadline, sig,
            currentSells  // Used as currentNonce on the signature verification
        );

        // Send special SELL to market contract (with the account as `seller` and `receiver`)
        // Dev note: this internally increments `marketData.sells` for account and invalidates current signature
        amountOut = _marketSell(marketData.market, account, account, outcome, sharesAmount, minAmountOut);
        return amountOut;
    }

    /** @notice Verifies a signature (ECDSA or ERC-1271) and its deadline/nonce */
    function _verifySignature(
        address account, uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 minAmountOut,
        uint256 nonce, uint256 deadline, bytes calldata sig, uint256 currentNonce
    ) internal view {
        // Verify deadline and nonce
        require(block.timestamp <= deadline, "Invalid deadline");
        // Verify signature nonce
        require(nonce == currentNonce, "Invalid nonce");

        // Struct Type-hash for the MarketSell message
        bytes32 marketSellTypehash = keccak256(
            "MarketSell(address account,uint256 marketId,uint256 outcome,int128 sharesAmount,uint256 minAmountOut,uint256 nonce,uint256 deadline)"
        );

        // Struct Hash: encodes the typehash with the message parameters
        bytes32 structHash = keccak256(
            abi.encode(
                marketSellTypehash,
                account, marketId, outcome, sharesAmount, minAmountOut,
                nonce, deadline
            )
        );
        // Digest: final hash that the signer signed
        bytes32 digest = _hashTypedDataV4(structHash);

        uint256 accountCodeSize;
        // Get account code size
        assembly { accountCodeSize := extcodesize(account) }

        // EOAs validate through ecrecover (EIP-7702 delegated EOAs can also sign with their own key)
        bool valid = _validateECDSASignature(account, digest, sig);
        // Fall back to ERC-1271 when there is code (smart wallets/contracts)
        if (!valid && accountCodeSize > 0) {
            valid = _validate1271Signature(account, digest, sig);
        }
        require(valid, "Invalid signature");
    }

    /** @notice Builds the EIP-712 digest for a struct hash */
    function _hashTypedDataV4(bytes32 structHash) internal view returns (bytes32) {
        // Copy the compile-time hashes into locals
        bytes32 hashedName = EIP712_HASHED_NAME;
        bytes32 hashedVersion = EIP712_HASHED_VERSION;
        bytes32 domainSeparator;
        bytes32 digest;
        // Domain Type-hash
        bytes32 domainTypehash = keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
        );
        assembly {
            // Scratch space at the free-memory pointer
            let ptr := mload(0x40)
            // typehash, hashed name, hashed version, chain id, this contract
            mstore(ptr, domainTypehash)
            mstore(add(ptr, 0x20), hashedName)
            mstore(add(ptr, 0x40), hashedVersion)
            mstore(add(ptr, 0x60), chainid())
            mstore(add(ptr, 0x80), address())
            // Domain separator is the hash of those 160 bytes (5 * 32)
            domainSeparator := keccak256(ptr, 0xa0)

            // 0x1901 in the top 2 bytes, then the domain separator, then the struct hash
            mstore(ptr, shl(240, 0x1901))
            mstore(add(ptr, 0x02), domainSeparator)
            mstore(add(ptr, 0x22), structHash)
            // Digest the signer signed: hash of those 66 bytes (2 + 32 + 32)
            digest := keccak256(ptr, 0x42)
        }
        return digest;
    }

    /** @notice Validates an ERC-1271 smart-wallet signature */
    function _validate1271Signature(
        address account, bytes32 digest, bytes calldata sig
    ) internal view returns (bool isValid) {
        // Ask the wallet if this signature is valid for the digest (a revert counts as invalid)
        (bool success, bytes memory result) = account.staticcall(
            abi.encodeWithSelector(IERC1271Wallet.isValidSignature.selector, digest, sig)
        );

        // A revert or a short return is an invalid signature
        if (!success || result.length < 32) {
            return false;
        }

        // ERC-1271 success is the isValidSignature selector (0x1626ba7e), ABI-encoded as bytes4
        bytes4 magicValue = abi.decode(result, (bytes4));
        isValid = magicValue == IERC1271Wallet.isValidSignature.selector;
        return isValid;
    }

    /** @notice Validates a canonical ECDSA signature (65 bytes, low-s, v=27/28) */
    function _validateECDSASignature(
        address account, bytes32 digest, bytes memory sig
    ) internal pure returns (bool isValid) {
        // ECDSA signatures are 65 bytes: r (32) + s (32) + v (1)
        if (sig.length != 65) {
            return false;
        }

        // Split the signature into r, s and v
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(sig, 0x20))
            s := mload(add(sig, 0x40))
            v := byte(0, mload(add(sig, 0x60)))
        }

        // v must be the canonical recovery id (27 or 28)
        if (v != 27 && v != 28) {
            return false;
        }
        // Compare s to n/2, half the secp256k1 group order. s above n/2 is the malleable twin of a valid signature
        uint256 SECP256K1_HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
        if (uint256(s) > SECP256K1_HALF_N) {
            return false;
        }

        // Recover the signer and check it is the account
        address recovered = ecrecover(digest, v, r, s);

        // ecrecover returns address(0) when it cannot recover a signer
        if (recovered == address(0)) {
            return false;
        }
        isValid = recovered == account;
        return isValid;
    }

    /**
     * @notice Redeems winning shares in batch for multiple accounts
     * @dev Allows market operators to execute "marketRedeemShares" for many accounts in a single transaction.
     * @dev The list of accounts needed could be calculated using the "SharesBought" events.
     * @param marketId Unique market identifier
     * @param accounts The list of accounts to redeem shares for (skips account if can not redeem)
     * @return redeems The number of successful redeems
     */
    function redeemMarketSharesBatch(
        uint256 marketId, address[] memory accounts
    ) external onlyMarketOperator lock returns (uint256 redeems) {
        // Get market from received market id
        MarketData storage marketData = markets[marketId];

        // Verify if the sender is the registered market operator of received market
        require(msg.sender == marketData.operator, "Not allowed operator");

        redeems = IPrecogMarketV8(marketData.market).redeemBatch(accounts);
        return redeems;
    }

    /*//////////////////////////////////////////////////////////////
                        CALLER FUNCTIONS
           Privileged functions for whitelisted integrations.
    //////////////////////////////////////////////////////////////*/

    /**
     * @notice Creates a market for trusted protocol callers with a whitelisted oracle and funder (managed by Admin)
     * @dev Allows trusted callers to test new collaterals using this function before whitelisting them.
     * @dev Market setup rules will always apply in addition to these whitelistings.
     * @param data Market metadata including question, resolution criteria, outcomes, dates, collateral
     * @param config Market parameters including oracle, liquidity, overround, sell fee and funder
     * @return newMarketId Unique identifier for the newly created market
     */
    function createCustomMarket(MarketData memory data, MarketConfig memory config) external onlyCaller lock
    returns (uint256 newMarketId) {
        // Verify that callers can only create markets with whitelisted oracles and funders (managed by Admin)
        require(allowedOracles[config.oracle], 'Oracle not allowed');
        require(allowedReceivers[config.collateralFunder], 'Not allowed funder');
        return _createMarket(data, config);
    }

    /**
     * @notice Withdraws market collateral to a whitelisted receiver for trusted callers
     * @dev Withdrawable collateral can only be received by whitelisted receivers (managed by Admin).
     * @param marketId Unique market identifier
     * @param to Whitelisted receiver of the withdrawn collateral
     * @return amount Total collateral withdrawn
     */
    function withdrawMarketCollateralTo(
        uint256 marketId, address to
    ) external onlyCaller lock returns (uint256 amount) {
        // Verify that callers can only withdraw funds to a whitelisted receiver (managed by Admin)
        require(allowedReceivers[to], 'Not allowed receiver');
        return IPrecogMarketV8(markets[marketId].market).withdrawAvailableCollateral(to);
    }

    /**
     * @notice Buys shares for an account using a payer-signed Permit2 transfer
     * @dev Allows trusted callers to execute gasless trades for accounts with a custom payer.
     * @dev The payer signs a Permit2 witness binding "account,market,outcome,shares,maxAmountIn".
     * @param account Address that will receive the purchased shares
     * @param payer Address that pays for the purchase and receives any refund
     * @param marketId Unique market identifier
     * @param outcome Outcome index for which shares are being bought (e.g., 1=YES, 2=NO)
     * @param sharesAmount Number of shares to buy (64.64 fixed point)
     * @param maxAmountIn Max amount of collateral tokens willing to spend (slippage protection)
     * @param nonce Permit2 nonce to prevent signature replay
     * @param deadline Unix timestamp after which signature expires
     * @param sig Permit2 signature from the payer authorizing the transfer
     * @return amountIn Actual collateral spent on the purchase
     */
    function buyMarketSharesForWithPayer(
        address account, address payer, uint256 marketId, uint256 outcome, int128 sharesAmount, uint256 maxAmountIn,
        uint256 nonce, uint256 deadline, bytes calldata sig
    ) external onlyCaller lock returns (uint256 amountIn) {
        // Get market from received market id
        MarketData storage marketData = markets[marketId];

        // Get maxAmountIn of tokens from the payer to this contract with Permit2 signature (with witness)
        // Permit2 recovers payer from sig; the caller is only a relay and cannot alter the trade.
        address collateral = marketData.collateral;
        bytes32 witness = keccak256(
            abi.encode(TRADE_WITH_PAYER_HASH, account, marketId, outcome, sharesAmount, maxAmountIn)
        );

        _permit2WitnessTransferFrom(
            collateral,                     // Token address
            payer,                          // Owner of the tokens
            address(this),                  // Receiver of the tokens
            maxAmountIn,                    // Transfer amount
            nonce,                          // Prevents signature replay
            deadline,                       // Limit block number to use the signature
            witness,                        // Witness hash
            TRADE_WITH_PAYER_WITNESS_TYPES, // Witness type string
            sig                             // Signature
        );
        amountIn = _marketBuy(marketData.market, account, address(this), outcome, sharesAmount, maxAmountIn);
        // If there is any leftover, return tokens to sender
        if (amountIn < maxAmountIn) {
            // SafeMath not needed (amountIn < maxAmountIn)
            IERC20(collateral).safeTransfer(payer, maxAmountIn - amountIn);
        }
        return amountIn;
    }

    /*//////////////////////////////////////////////////////////////
                        ADMIN FUNCTIONS
    //////////////////////////////////////////////////////////////*/

    /** @notice Grants market operator role */
    function addMarketOperator(address account) external onlyAdmin {
        grantRole(MARKET_OPERATOR_ROLE, account);
    }

    /** @notice Revokes market operator role */
    function removeMarketOperator(address account) external onlyAdmin {
        revokeRole(MARKET_OPERATOR_ROLE, account);
    }

    /**
     * @notice Grants caller role to an account
     * @dev Trusted protocol role; grant only to audited protocol servers.
     */
    function addCaller(address account) external onlyAdmin {
        grantRole(CALLER_ROLE, account);
    }

    /** @notice Revokes caller role from an account */
    function removeCaller(address account) external onlyAdmin {
        revokeRole(CALLER_ROLE, account);
    }

    /** @notice Grants admin role to an account */
    function addAdmin(address account) external onlyAdmin {
        grantRole(ADMIN_ROLE, account);
    }

    /** @notice Revokes admin role from an account */
    function removeAdmin(address account) external onlyAdmin {
        revokeRole(ADMIN_ROLE, account);
    }

    /** @notice Registers a collateral token owned by this contract */
    function addOwnedCollateral(address collateral) external onlyAdmin {
        require(!ownedCollaterals[collateral]);
        require(IPrecogToken(collateral).owner() == address(this));
        ownedCollaterals[collateral] = true;
    }

    /** @notice Unregisters an owned collateral token */
    function removeOwnedCollateral(address collateral) external onlyAdmin {
        require(ownedCollaterals[collateral]);
        ownedCollaterals[collateral] = false;
    }

    /** @notice Whitelists an address to receive market collateral withdrawals */
    function addAllowedReceiver(address receiver) external onlyAdmin {
        require(!allowedReceivers[receiver]);
        allowedReceivers[receiver] = true;
    }

    /** @notice Removes an address from the allowed receivers whitelist */
    function removeAllowedReceiver(address receiver) external onlyAdmin {
        require(allowedReceivers[receiver]);
        allowedReceivers[receiver] = false;
    }

    /** @notice Whitelists an oracle for market creation */
    function addAllowedOracle(address oracle) external onlyAdmin {
        require(!allowedOracles[oracle]);
        allowedOracles[oracle] = true;
    }

    /** @notice Removes an oracle from the whitelist */
    function removeAllowedOracle(address oracle) external onlyAdmin {
        require(allowedOracles[oracle]);
        allowedOracles[oracle] = false;
    }

    /** @notice Whitelists a collateral token for market creation */
    function addAllowedCollateral(address collateral) external onlyAdmin {
        require(!allowedCollaterals[collateral]);
        allowedCollaterals[collateral] = true;
    }

    /** @notice Removes a collateral token from the whitelist */
    function removeAllowedCollateral(address collateral) external onlyAdmin {
        require(allowedCollaterals[collateral]);
        allowedCollaterals[collateral] = false;
    }

    /**
     * @notice Sets the base market implementation for cloning
     * @dev Admin-only; `market` must be a deployed implementation (non-zero code).
     * @dev Also initializes the master lock; call it during deployment.
     */
    function setBaseMarket(address market) external onlyAdmin {
        baseMarket = market;

        // Initialize all market `lock` functions
        unlocked = 1;
    }

    /** @notice Sets the minimum overround required for market creation */
    function setMarketMinOverround(uint256 overround) external onlyAdmin {
        marketMinOverround = overround;
    }

    /** @notice Sets the minimum sell fee factor allowed for markets */
    function setMarketMinSellFeeFactor(int256 sellFeeFactor) external onlyAdmin {
        marketMinSellFeeFactor = sellFeeFactor;
    }

    /** @notice Sets the protocol fee factor (ProtocolFee = 1 / feeFactor) */
    function setProtocolFeeFactor(uint256 feeFactor) external onlyAdmin {
        protocolFeeFactor = feeFactor;
    }

    /**
     * @notice Updates market metadata and configuration (emergency use only)
     * @dev Pass 0, empty strings or address(0) to skip updating specific fields (except sellFeeFactor).
     */
    function updateMarket(
        uint256 id,
        string memory question,
        string memory resolutionCriteria,
        string memory imageURL,
        string memory category,
        string memory outcomes,
        address marketCreator,
        uint256 startTimestamp,
        uint256 endTimestamp,
        address marketOracle,
        int256 sellFeeFactor
    ) external onlyAdmin {
        // Get market from received id
        MarketData storage marketData = markets[id];

        // Validate received market implementation
        require(marketData.market != address(0), "Invalid market");

        // Verify and update market parameters on master
        if (bytes(question).length > 0) marketData.question = question;
        if (bytes(resolutionCriteria).length > 0) marketData.resolutionCriteria = resolutionCriteria;
        if (bytes(imageURL).length > 0) marketData.imageURL = imageURL;
        if (bytes(category).length > 0) marketData.category = category;
        if (bytes(outcomes).length > 0) marketData.outcomes = outcomes;
        if (marketCreator != address(0)) marketData.creator = marketCreator;

        // Verify and update market parameters on market instance
        if (marketOracle != address(0)) {
            IPrecogMarketV8(marketData.market).updateOracle(marketOracle);
        }
        if (sellFeeFactor >= 0) {
            IPrecogMarketV8(marketData.market).updateSellFeeFactor(uint256(sellFeeFactor));
        }
        bool updateDates = false;
        if (startTimestamp > 0) {
            marketData.startTimestamp = startTimestamp;
            updateDates = true;
        }
        if (endTimestamp > 0) {
            marketData.endTimestamp = endTimestamp;
            updateDates = true;
        }
        if (updateDates) {
            IPrecogMarketV8(marketData.market).updateDates(marketData.startTimestamp, marketData.endTimestamp);
        }
    }

    /** @notice Withdraws accidentally sent non-collateral tokens from a market contract */
    function marketWithdraw(uint256 marketId, address marketToken) external onlyAdmin lock {
        IPrecogMarketV8(markets[marketId].market).withdraw(marketToken);
    }

    /**
     * @notice Transfers ownership of a market contract
     * @dev Clones have an unlimited master allowance; only transfer to a trusted owner.
     */
    function marketTransferOwnership(uint256 marketId, address newOwner) external onlyAdmin {
        IPrecogMarketV8(markets[marketId].market).transferOwnership(newOwner);
    }

    /** @notice Mints owned collateral tokens */
    function ownedTokenMint(address ownedToken, address to, uint256 amount) external onlyAdmin {
        IPrecogToken(ownedToken).mint(to, amount);
    }

    /** @notice Burns owned collateral tokens */
    function ownedTokenBurn(address ownedToken, address from, uint256 amount) external onlyAdmin {
        IPrecogToken(ownedToken).burn(from, amount);
    }

    /** @notice Moves owned collateral tokens between addresses */
    function ownedTokenMove(address ownedToken, address from, address to, uint256 amount) external onlyAdmin {
        IPrecogToken(ownedToken).move(from, to, amount);
    }

    /** @notice Transfers ownership of an owned collateral token */
    function ownedTokenTransferOwnership(address ownedToken, address newPrecogMaster) external onlyAdmin {
        IPrecogToken(ownedToken).transferOwnership(newPrecogMaster);
    }

    /**
     * @notice Withdraws ETH or tokens from the master contract
     * @param _token Token address to withdraw, or address(0) for ETH
     * @return amount Withdrawn amount
     */
    function withdraw(address _token) external onlyAdmin lock returns (uint256 amount) {
        if (_token == address(0)) {
            amount = address(this).balance;
            (bool ok,) = msg.sender.call{value: amount}("");
            require(ok);
        } else {
            amount = IERC20(_token).balanceOf(address(this));
            IERC20(_token).safeTransfer(msg.sender, amount);
        }
        return amount;
    }
}
