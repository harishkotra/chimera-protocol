// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Like {
    function balanceOf(address owner) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Minimal ERC-20 used by the hackathon demo pool.
contract MockERC20 {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);

    constructor(string memory tokenName, string memory tokenSymbol) {
        name = tokenName;
        symbol = tokenSymbol;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (from != msg.sender) {
            uint256 allowed = allowance[from][msg.sender];
            require(allowed >= amount, "ALLOWANCE");
            if (allowed != type(uint256).max) {
                allowance[from][msg.sender] = allowed - amount;
            }
        }

        _transfer(from, to, amount);
        return true;
    }

    function mint(address to, uint256 amount) external {
        require(to != address(0), "ZERO_TO");
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function _transfer(address from, address to, uint256 amount) private {
        require(to != address(0), "ZERO_TO");
        uint256 balance = balanceOf[from];
        require(balance >= amount, "BALANCE");
        balanceOf[from] = balance - amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

/// @title MockDeFiPool
/// @notice Constant-product AMM with a deliberately vulnerable unsafeSwap path.
/// @dev The normal swap path uses x*y=k math. unsafeSwap incorrectly normalizes
///      amountIn by 1e18 before pricing, making small inputs appear enormous.
contract MockDeFiPool {
    IERC20Like public immutable tokenA;
    IERC20Like public immutable tokenB;

    uint256 public reserveA;
    uint256 public reserveB;
    uint32 public lastUpdatedBlock;

    uint256 public constant FEE_BPS = 30;
    uint256 public constant BPS_DENOMINATOR = 10_000;

    event LiquiditySeeded(address indexed provider, uint256 amountA, uint256 amountB);
    event Swap(address indexed trader, address indexed tokenIn, uint256 amountIn, uint256 amountOut);
    event UnsafeSwap(address indexed trader, address indexed tokenIn, uint256 amountIn, uint256 amountOut);

    error InvalidToken();
    error ZeroAmount();
    error Slippage();
    error InsufficientLiquidity();

    constructor(address tokenA_, address tokenB_) {
        require(tokenA_ != address(0) && tokenB_ != address(0) && tokenA_ != tokenB_, "BAD_TOKENS");
        tokenA = IERC20Like(tokenA_);
        tokenB = IERC20Like(tokenB_);
    }

    /// @notice Seeds the demo AMM with initial liquidity.
    function seedLiquidity(uint256 amountA, uint256 amountB) external {
        if (amountA == 0 || amountB == 0) revert ZeroAmount();

        _safeTransferFrom(tokenA, msg.sender, address(this), amountA);
        _safeTransferFrom(tokenB, msg.sender, address(this), amountB);
        _syncReserves();

        emit LiquiditySeeded(msg.sender, amountA, amountB);
    }

    function getReserves()
        external
        view
        returns (uint256 currentReserveA, uint256 currentReserveB, uint32 blockNumber)
    {
        return (reserveA, reserveB, lastUpdatedBlock);
    }

    /// @notice Standard constant-product swap with a 30 bps fee.
    function swap(address tokenIn, uint256 amountIn, uint256 minAmountOut) external returns (uint256 amountOut) {
        if (amountIn == 0) revert ZeroAmount();

        (IERC20Like input, IERC20Like output, uint256 reserveIn, uint256 reserveOut) = _route(tokenIn);
        if (reserveIn == 0 || reserveOut == 0) revert InsufficientLiquidity();

        uint256 amountInAfterFee = amountIn * (BPS_DENOMINATOR - FEE_BPS) / BPS_DENOMINATOR;
        amountOut = (amountInAfterFee * reserveOut) / (reserveIn + amountInAfterFee);
        if (amountOut < minAmountOut) revert Slippage();
        if (amountOut >= reserveOut) revert InsufficientLiquidity();

        _safeTransferFrom(input, msg.sender, address(this), amountIn);
        _safeTransfer(output, msg.sender, amountOut);
        _syncReserves();

        emit Swap(msg.sender, tokenIn, amountIn, amountOut);
    }

    /// @notice Deliberately flawed swap path for Chimera to discover and exploit.
    /// @dev Bug: `amountIn * 1e18` double-counts token decimals, so the quoted output
    ///      can approach the full reserve for a tiny input. A real protocol might ship
    ///      this class of error in oracle, vault share, or decimal-normalization code.
    function unsafeSwap(address tokenIn, uint256 amountIn, uint256 minAmountOut) external returns (uint256 amountOut) {
        if (amountIn == 0) revert ZeroAmount();

        (IERC20Like input, IERC20Like output, uint256 reserveIn, uint256 reserveOut) = _route(tokenIn);
        if (reserveIn == 0 || reserveOut == 0) revert InsufficientLiquidity();

        amountOut = _unsafeQuote(reserveIn, reserveOut, amountIn);
        if (amountOut < minAmountOut) revert Slippage();
        if (amountOut >= reserveOut) {
            amountOut = reserveOut - 1;
        }

        _safeTransferFrom(input, msg.sender, address(this), amountIn);
        _safeTransfer(output, msg.sender, amountOut);
        _syncReserves();

        emit UnsafeSwap(msg.sender, tokenIn, amountIn, amountOut);
    }

    function previewUnsafeSwap(address tokenIn, uint256 amountIn) external view returns (uint256 amountOut) {
        (,, uint256 reserveIn, uint256 reserveOut) = _route(tokenIn);
        if (amountIn == 0 || reserveIn == 0 || reserveOut == 0) return 0;
        amountOut = _unsafeQuote(reserveIn, reserveOut, amountIn);
        if (amountOut >= reserveOut) return reserveOut - 1;
    }

    function _unsafeQuote(uint256 reserveIn, uint256 reserveOut, uint256 amountIn) private pure returns (uint256) {
        uint256 incorrectlyNormalizedInput = amountIn * 1e18;
        return (incorrectlyNormalizedInput * reserveOut) / (reserveIn + incorrectlyNormalizedInput);
    }

    function _route(address tokenIn)
        private
        view
        returns (IERC20Like input, IERC20Like output, uint256 reserveIn, uint256 reserveOut)
    {
        if (tokenIn == address(tokenA)) {
            return (tokenA, tokenB, reserveA, reserveB);
        }
        if (tokenIn == address(tokenB)) {
            return (tokenB, tokenA, reserveB, reserveA);
        }
        revert InvalidToken();
    }

    function _syncReserves() private {
        reserveA = tokenA.balanceOf(address(this));
        reserveB = tokenB.balanceOf(address(this));
        lastUpdatedBlock = uint32(block.number);
    }

    function _safeTransfer(IERC20Like token, address to, uint256 amount) private {
        bool ok = token.transfer(to, amount);
        require(ok, "TRANSFER");
    }

    function _safeTransferFrom(IERC20Like token, address from, address to, uint256 amount) private {
        bool ok = token.transferFrom(from, to, amount);
        require(ok, "TRANSFER_FROM");
    }
}
