// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import "../CarbonMarketplace.sol";

/**
 * @dev Test helper only, never deployed. It calls back into the marketplace at the two moments
 *      a trade hands control to someone else: when a seller is paid and when a buyer gets credits.
 */
contract ReentrantTrader is ERC1155Holder {
    CarbonMarketplace private immutable marketplace;
    bytes private attack;

    bool public attempted;
    bool public succeeded;

    constructor(CarbonMarketplace _marketplace) {
        marketplace = _marketplace;
    }

    function setAttack(bytes calldata data) external {
        attack = data;
    }

    function list(uint256 amount, uint256 price) external {
        marketplace.listCredits(amount, price);
    }

    function buy(uint256 listingId, uint256 amount) external payable {
        marketplace.purchasePartial{value: msg.value}(listingId, amount);
    }

    receive() external payable {
        _attack();
    }

    function onERC1155Received(address operator, address from, uint256 id, uint256 value, bytes memory data)
        public
        override
        returns (bytes4)
    {
        _attack();
        return super.onERC1155Received(operator, from, id, value, data);
    }

    function _attack() private {
        if (attack.length == 0) return;
        attempted = true;
        (succeeded, ) = address(marketplace).call(attack);
    }
}
