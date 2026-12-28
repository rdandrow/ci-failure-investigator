Checkout: handle errors in one place

Finding delivery options and placing an order each had their own copy of the same error handling. There's one helper for both now, and the file is easier to follow.

No change for shoppers, apart from a little more room around the messages.
